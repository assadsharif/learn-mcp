// The embedding helpers (src/embedding.ts) and the Workers AI REST embedder
// the embed script uses (scripts/workers-ai.ts), with a fake fetch: no
// network, no Cloudflare account.
import { describe, expect, it } from "vitest";
import { readPolicyFolder } from "../../scripts/policy-loader.ts";
import { workersAi } from "../../scripts/workers-ai.ts";
import {
  BGE_M3,
  checkVectors,
  cosineSimilarity,
  DIMENSIONS,
  EmbeddingError,
  embedderFromSetting,
  testEmbed,
} from "../../src/embedding.ts";

const vec = (n: number, value = 0.1) => new Array<number>(n).fill(value);

describe("checkVectors: fails loudly", () => {
  it("accepts one 1,024-number vector per text", () => {
    expect(checkVectors([vec(DIMENSIONS), vec(DIMENSIONS)], 2)).toHaveLength(2);
  });

  it.each([
    ["a 768-number vector", [vec(768)], 1],
    ["a missing vector", [vec(DIMENSIONS)], 2],
    ["an extra vector", [vec(DIMENSIONS), vec(DIMENSIONS)], 1],
    ["a NaN inside", [[...vec(DIMENSIONS - 1), Number.NaN]], 1],
    ["not a list", { data: [] }, 1],
  ])("refuses %s", (_name, vectors, count) => {
    expect(() => checkVectors(vectors, count)).toThrow(EmbeddingError);
  });
});

describe("EMBEDDER setting", () => {
  it("knows bge-m3 and test, and refuses anything else rather than guessing", () => {
    expect(embedderFromSetting("bge-m3")).toBe("bge-m3");
    expect(embedderFromSetting("test")).toBe("test");
    expect(() => embedderFromSetting("bge-m4")).toThrow(EmbeddingError);
    expect(() => embedderFromSetting(undefined)).toThrow(EmbeddingError);
  });
});

describe("the test embedder", () => {
  it("is deterministic, 1,024 numbers long and of length 1", () => {
    const [a] = testEmbed(["Discounts above 5% need a manager."]);
    const [b] = testEmbed(["Discounts above 5% need a manager."]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(DIMENSIONS);
    expect(Math.hypot(...a!)).toBeCloseTo(1, 10);
  });

  it("still gives a usable vector for a text with no meaningful words", () => {
    expect(() => checkVectors(testEmbed(["the and of"]), 1)).not.toThrow();
  });

  // Plumbing, not meaning: real search quality is measured with bge-m3 by
  // the question set (instruction 7). These check the stand-in is good
  // enough for the search tests that build on it.
  const rules = readPolicyFolder("policies/company-a").flatMap((d) => d.passages.map((p) => ({ doc: d.documentId, ...p })));
  const ruleVectors = testEmbed(rules.map((r) => r.content));
  const best = (question: string) => {
    const [q] = testEmbed([question]);
    const scored = rules.map((r, i) => ({ ...r, score: cosineSimilarity(q!, ruleVectors[i]!) }));
    return scored.sort((x, y) => y.score - x.score)[0]!;
  };

  it.each([
    ["Can I knock 12% off a big order?", "discounts"],
    ["A customer wants to send back a broken item", "returns"],
    ["How long does an approved customer have to pay an invoice?", "credit-terms"],
  ])("ranks the right document first for %j", (question, doc) => {
    expect(best(question).doc).toBe(doc);
  });
});

describe("workersAi (the embed script's bge-m3)", () => {
  const ACCOUNT = "0123456789abcdef0123456789abcdef";
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("calls bge-m3 for the account with the token, and returns the vectors", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ai = workersAi(ACCOUNT, "token-123", async (url, init) => {
      calls.push({ url: String(url), init: init! });
      return reply({ success: true, result: { shape: [2, DIMENSIONS], data: [vec(DIMENSIONS), vec(DIMENSIONS)] } });
    });
    expect(ai.model).toBe(BGE_M3);
    await expect(ai.embed(["a", "b"])).resolves.toHaveLength(2);
    expect(calls[0]!.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/@cf/baai/bge-m3`);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer token-123");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ text: ["a", "b"] });
  });

  it("sends texts in batches of 50", async () => {
    const sizes: number[] = [];
    const ai = workersAi(ACCOUNT, "t", async (_url, init) => {
      const n = (JSON.parse(String(init!.body)) as { text: string[] }).text.length;
      sizes.push(n);
      return reply({ success: true, result: { data: Array.from({ length: n }, () => vec(DIMENSIONS)) } });
    });
    await expect(ai.embed(Array.from({ length: 120 }, (_, i) => `text ${i}`))).resolves.toHaveLength(120);
    expect(sizes).toEqual([50, 50, 20]);
  });

  it("fails loudly on 768-number vectors", async () => {
    const ai = workersAi(ACCOUNT, "t", async () => reply({ success: true, result: { data: [vec(768)] } }));
    await expect(ai.embed(["a"])).rejects.toThrow(/768 numbers/);
  });

  it("says plainly when the token is refused, without echoing it", async () => {
    const ai = workersAi(ACCOUNT, "secret-token-value", async () => reply({ success: false }, 403));
    const err = await ai.embed(["a"]).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/refused the token/);
    expect((err as Error).message).not.toContain("secret-token-value");
  });
});
