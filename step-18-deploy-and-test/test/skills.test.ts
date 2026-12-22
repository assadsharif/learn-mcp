// Skills over MCP, end to end through /mcp (step 10).
//
// What a client needs before it loads a skill: the server says it serves
// skills (the capability), skills/list shows each skill's frontmatter and a
// manifest of its files with SHA-256 digests and sizes, skills/get finds one
// by URI, and resources/read returns exactly the bytes the digest promises.
// Every answer is marked cacheScope "private", so no shared cache can hand
// one company's skill list to another.
import { worker } from "./worker";
import { beforeAll, describe, expect, it } from "vitest";
import { MONTHLY_SALES_REVIEW } from "../src/skills";
import { rpc } from "./mcp";
import { MCP_URL, connectNewUser, type Connected } from "./oauth";

type SkillEntry = {
  uri: string;
  frontmatter: { name: string; description: string };
  resources: { uri: string; digest: string; size: number }[] | "dynamic";
};

type SkillsReply = {
  result?: {
    capabilities?: { extensions?: Record<string, unknown> };
    skills?: SkillEntry[];
    skill?: SkillEntry;
    contents?: { uri: string; mimeType?: string; text?: string }[];
    ttlMs?: number;
    cacheScope?: string;
  };
  error?: { code: number; message: string };
};

const call = async (token: string, method: string, params: Record<string, unknown>, name?: string) =>
  (await rpc(token, method, params, name)) as SkillsReply;

// The digest a client computes from the bytes it reads.
async function sha256(text: string): Promise<{ hex: string; size: number }> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { hex, size: bytes.length };
}

let user: Connected;

beforeAll(async () => {
  user = await connectNewUser("dana.skills@example.test");
});

describe("skills over MCP", () => {
  it("declares the skills extension capability", async () => {
    const reply = await call(user.accessToken, "server/discover", {});
    expect(reply.error).toBeUndefined();
    expect(reply.result?.capabilities?.extensions?.["io.modelcontextprotocol/skills"]).toBeDefined();
  });

  it("skills/list shows the shared skill with its frontmatter and a manifest matching the served bytes", async () => {
    const reply = await call(user.accessToken, "skills/list", {});
    expect(reply.error).toBeUndefined();
    const entry = reply.result?.skills?.find((s) => s.uri === MONTHLY_SALES_REVIEW.uri);
    expect(entry).toBeDefined();
    expect(entry?.frontmatter.name).toBe("monthly-sales-review");
    expect(entry?.frontmatter.description).toContain("monthly sales review");

    // The manifest lists SKILL.md with the digest and size of what resources/read returns.
    const read = await call(user.accessToken, "resources/read", { uri: MONTHLY_SALES_REVIEW.uri }, MONTHLY_SALES_REVIEW.uri);
    const served = read.result?.contents?.[0]?.text ?? "";
    const { hex, size } = await sha256(served);
    expect(Array.isArray(entry?.resources)).toBe(true);
    const file = (entry?.resources as Exclude<SkillEntry["resources"], "dynamic">).find((r) => r.uri === MONTHLY_SALES_REVIEW.uri);
    expect(file?.digest).toBe(`sha256:${hex}`);
    expect(file?.size).toBe(size);
  });

  it("skills/get finds the skill by its URI", async () => {
    const reply = await call(user.accessToken, "skills/get", { uri: MONTHLY_SALES_REVIEW.uri });
    expect(reply.error).toBeUndefined();
    expect(reply.result?.skill?.uri).toBe(MONTHLY_SALES_REVIEW.uri);
    expect(reply.result?.skill?.frontmatter.name).toBe("monthly-sales-review");
  });

  it("skills/get for a skill the server doesn't serve is a -32602 error", async () => {
    const reply = await call(user.accessToken, "skills/get", { uri: "skill://stockroom/no-such-skill/SKILL.md" });
    expect(reply.result).toBeUndefined();
    expect(reply.error?.code).toBe(-32602);
  });

  it("resources/read returns SKILL.md exactly, as markdown", async () => {
    const reply = await call(user.accessToken, "resources/read", { uri: MONTHLY_SALES_REVIEW.uri }, MONTHLY_SALES_REVIEW.uri);
    expect(reply.error).toBeUndefined();
    const content = reply.result?.contents?.[0];
    expect(content?.uri).toBe(MONTHLY_SALES_REVIEW.uri);
    expect(content?.mimeType).toBe("text/markdown");
    expect(content?.text).toBe(MONTHLY_SALES_REVIEW.text);
  });

  it("marks every skills answer cacheScope private", async () => {
    const replies = [
      await call(user.accessToken, "skills/list", {}),
      await call(user.accessToken, "skills/get", { uri: MONTHLY_SALES_REVIEW.uri }),
      await call(user.accessToken, "resources/read", { uri: MONTHLY_SALES_REVIEW.uri }, MONTHLY_SALES_REVIEW.uri),
    ];
    for (const reply of replies) {
      expect(reply.error).toBeUndefined();
      expect(reply.result?.cacheScope).toBe("private");
    }
  });

  it("refuses skills/list without a token (401)", async () => {
    const res = await worker.fetch(
      new Request(MCP_URL, {
        method: "POST",
        headers: {
          host: "localhost:8787",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "skills/list",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "skills/list", params: {} }),
      }),
    );
    expect(res.status).toBe(401);
  });
});

// Step 10, instruction 6: tools vs. skills. The skill's "amounts are
// Pakistani rupees" rule never reaches an app that doesn't load skills, so
// every tool whose description talks about money must name the unit itself.
describe("tool descriptions carry their own per-call rules", () => {
  it("every tool description that mentions a price, total or revenue says Pakistani rupees", async () => {
    const reply = (await rpc(user.accessToken, "tools/list", {})) as { result?: { tools?: { name: string; description?: string }[] } };
    const tools = reply.result?.tools ?? [];
    const money = tools
      // update_company_playbook's only money word is an "Rs ..." example; it returns no amounts.
      .filter((t) => t.name !== "update_company_playbook")
      .filter((t) => /\b(prices?|totals?|revenue)\b/i.test(t.description ?? ""));
    expect(money.length).toBeGreaterThan(0);
    const missing = money.filter((t) => !(t.description ?? "").includes("Pakistani rupees")).map((t) => t.name);
    expect(missing).toEqual([]);
  });
});
