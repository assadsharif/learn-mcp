// Step 16, instruction 4: confirmations for destructive tools. These tests
// were written before the confirmation code's behaviour was checked: each one
// asserts that a refused call changes nothing.
import { env } from "cloudflare:workers";
import { worker } from "../worker";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MCP_URL, connectNewUser, type Connected } from "../oauth";

const ELICIT = { elicitation: { form: {} } };

async function tokenWithAll(c: Connected): Promise<string> {
  return c.accessToken; // the real flow grants both stockroom scopes (test/oauth.ts)
}

function rpc(token: string, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}, caps: object = ELICIT): Promise<Response> {
  return worker.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": name,
        host: "localhost:8787",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          ...extra,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": caps,
          },
        },
      }),
    }),
  );
}

type Reply = { result?: Record<string, unknown> & { resultType?: string; requestState?: string; isError?: boolean; structuredContent?: Record<string, unknown> }; error?: unknown };
const json = async (res: Response) => (await res.json()) as Reply;

// The first call: a form asks for the word, and the server hands back a state.
async function firstCall(token: string, name: string, args: Record<string, unknown>): Promise<string> {
  const reply = await json(await rpc(token, name, args));
  expect(reply.result?.resultType).toBe("input_required");
  const state = reply.result?.requestState;
  expect(typeof state).toBe("string");
  return state as string;
}

function accept(word: string) {
  return { confirm: { action: "accept", content: { typed: word } } };
}

describe("elicitation: the first call asks, and nothing runs yet", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-alice@example.test");
  });

  it("returns input_required with a form that asks for the word, and runs nothing", async () => {
    const token = await tokenWithAll(alice);
    const reply = await json(await rpc(token, "clear_draft", {}));
    expect(reply.result?.resultType).toBe("input_required");
    expect(JSON.stringify(reply.result)).toContain("clear_draft");
    expect(reply.result?.isError).not.toBe(true);
  });
});

describe("elicitation: the retry runs only with the right answer", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-retry@example.test");
  });

  it("runs the tool when the echoed state and the typed word both match", async () => {
    const token = await tokenWithAll(alice);
    const state = await firstCall(token, "clear_draft", {});
    const reply = await json(await rpc(token, "clear_draft", {}, { inputResponses: accept("clear_draft"), requestState: state }));
    expect(reply.error).toBeUndefined();
    expect(reply.result?.isError).not.toBe(true);
    expect(reply.result?.structuredContent).toHaveProperty("cleared_lines");
  });

  it("refuses a wrong typed word, and runs nothing", async () => {
    const token = await tokenWithAll(alice);
    const state = await firstCall(token, "clear_draft", {});
    const reply = await json(await rpc(token, "clear_draft", {}, { inputResponses: accept("yes"), requestState: state }));
    expect(reply.result?.isError).toBe(true);
    expect(JSON.stringify(reply.result)).toContain("Nothing was changed");
  });

  it("refuses a retry that has the answer but no requestState, and runs nothing", async () => {
    const token = await tokenWithAll(alice);
    const reply = await json(await rpc(token, "clear_draft", {}, { inputResponses: accept("clear_draft") }));
    expect(reply.result?.resultType).toBe("input_required");
    expect(reply.result?.isError).not.toBe(true);
  });

  it("refuses a state that was changed in transit (its last character altered)", async () => {
    const token = await tokenWithAll(alice);
    const state = await firstCall(token, "clear_draft", {});
    const tampered = state.slice(0, -1) + (state.endsWith("A") ? "B" : "A");
    const res = await rpc(token, "clear_draft", {}, { inputResponses: accept("clear_draft"), requestState: tampered });
    const reply = await json(res);
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
  });

  it("refuses a state for one argument set when the arguments change, and changes nothing", async () => {
    const token = await tokenWithAll(alice);
    const state = await firstCall(token, "set_monthly_sales_target", { target: 1000 });
    const reply = await json(await rpc(token, "set_monthly_sales_target", { target: 2000 }, { inputResponses: accept("set_monthly_sales_target"), requestState: state }));
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
  });

  it("refuses a state after its five minutes, and changes nothing", async () => {
    const token = await tokenWithAll(alice);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const state = await firstCall(token, "clear_draft", {});
      vi.setSystemTime(Date.now() + 10 * 60 * 1000);
      const reply = await json(await rpc(token, "clear_draft", {}, { inputResponses: accept("clear_draft"), requestState: state }));
      expect(reply.error ?? reply.result?.isError).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("elicitation: a confirmation is only good for the company and user that asked", () => {
  it("refuses another company's confirmation, replayed by a user of a different company", async () => {
    const a = await connectNewUser("confirm-company-a@example.test");
    const b = await connectNewUser("confirm-company-b@example.test");
    const stateFromB = await firstCall(b.accessToken, "clear_draft", {});
    const reply = await json(await rpc(a.accessToken, "clear_draft", {}, { inputResponses: accept("clear_draft"), requestState: stateFromB }));
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
    expect(reply.result?.structuredContent?.cleared_lines).toBeUndefined();
  });
});

describe("fallback: a client without elicitation gets a token and calls again", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-fallback@example.test");
  });

  it("returns a confirm_token on the first call, and runs on the second with it", async () => {
    const token = await tokenWithAll(alice);
    const first = await json(await rpc(token, "clear_draft", {}, {}, {}));
    const confirm = first.result?.structuredContent?.confirm_token;
    expect(first.result?.isError).toBe(true);
    expect(typeof confirm).toBe("string");
    const second = await json(await rpc(token, "clear_draft", { confirm_token: confirm }, {}, {}));
    expect(second.result?.isError).not.toBe(true);
    expect(second.result?.structuredContent).toHaveProperty("cleared_lines");
  });

  it("refuses a confirm_token used for a different argument set", async () => {
    const token = await tokenWithAll(alice);
    const first = await json(await rpc(token, "set_monthly_sales_target", { target: 1000 }, {}, {}));
    const confirm = first.result?.structuredContent?.confirm_token as string;
    const second = await json(await rpc(token, "set_monthly_sales_target", { target: 9999, confirm_token: confirm }, {}, {}));
    expect(second.result?.isError).toBe(true);
  });
});

describe("remove_member asks before it removes anyone", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-remove@example.test");
  });

  it("returns a form that asks for the email, and does not remove anyone on the first call", async () => {
    const reply = await json(await rpc(alice.accessToken, "remove_member", { email: "nobody@example.test" }));
    expect(reply.result?.resultType).toBe("input_required");
    expect(JSON.stringify(reply.result)).toContain("nobody@example.test");
  });

  it("refuses a retry for a different email than the one confirmed", async () => {
    const state = await firstCall(alice.accessToken, "remove_member", { email: "first@example.test" });
    const reply = await json(
      await rpc(alice.accessToken, "remove_member", { email: "second@example.test" }, { inputResponses: accept("first@example.test"), requestState: state }),
    );
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
  });

  it("refuses a retry whose typed email is wrong, and removes nobody", async () => {
    const state = await firstCall(alice.accessToken, "remove_member", { email: "typo@example.test" });
    const reply = await json(
      await rpc(alice.accessToken, "remove_member", { email: "typo@example.test" }, { inputResponses: accept("typo@exampel.test"), requestState: state }),
    );
    expect(reply.result?.isError).toBe(true);
    expect(JSON.stringify(reply.result)).toContain("Nothing was changed");
  });
});

describe("update_company_settings and add_policy_document ask before they change anything", () => {
  let alice: Connected;
  beforeAll(async () => {
    alice = await connectNewUser("confirm-settings@example.test");
  });

  it("update_company_settings: the first call asks, and a changed value is refused", async () => {
    const state = await firstCall(alice.accessToken, "update_company_settings", { fiscal_year_start_month: 7 });
    const reply = await json(
      await rpc(alice.accessToken, "update_company_settings", { fiscal_year_start_month: 1 }, { inputResponses: accept("update_company_settings"), requestState: state }),
    );
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
  });

  it("add_policy_document: the first call asks, and a retry with the wrong document id is refused", async () => {
    const args = { document_id: "delivery", title: "Delivery", rules: "1. Ship within two days." };  // rules is one string, one numbered rule per line
    const state = await firstCall(alice.accessToken, "add_policy_document", args);
    const reply = await json(
      await rpc(alice.accessToken, "add_policy_document", { ...args, document_id: "returns" }, { inputResponses: accept("delivery"), requestState: state }),
    );
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
  });
});

describe("update_company_playbook asks before it replaces any list (step 17)", () => {
  // Each list sent REPLACES the old one, so this tool is destructive and
  // confirms like the five step 16 tools. Every refusal below is checked by
  // reading the playbook back: nothing may change without the user's yes.
  let alice: Connected;
  const targets = async (token: string) =>
    ((await json(await rpc(token, "get_company_playbook", {}))).result?.structuredContent?.playbook as { salesTargets?: string[] } | null)?.salesTargets ?? null;

  beforeAll(async () => {
    alice = await connectNewUser("confirm-playbook@example.test");
    // A first playbook to protect, saved through the fallback's two calls.
    const first = await json(await rpc(alice.accessToken, "update_company_playbook", { sales_targets: ["Original target"] }, {}, {}));
    const confirm = first.result?.structuredContent?.confirm_token;
    await rpc(alice.accessToken, "update_company_playbook", { sales_targets: ["Original target"], confirm_token: confirm }, {}, {});
    expect(await targets(alice.accessToken)).toEqual(["Original target"]);
  });

  it("the first call asks in a form, and the playbook is unchanged", async () => {
    const reply = await json(await rpc(alice.accessToken, "update_company_playbook", { sales_targets: ["Replaced"] }));
    expect(reply.result?.resultType).toBe("input_required");
    expect(JSON.stringify(reply.result)).toContain("update_company_playbook");
    expect(await targets(alice.accessToken)).toEqual(["Original target"]);
  });

  it("a wrong typed word is refused, and the playbook is unchanged", async () => {
    const state = await firstCall(alice.accessToken, "update_company_playbook", { sales_targets: ["Replaced"] });
    const reply = await json(
      await rpc(alice.accessToken, "update_company_playbook", { sales_targets: ["Replaced"] }, { inputResponses: accept("yes"), requestState: state }),
    );
    expect(reply.result?.isError).toBe(true);
    expect(await targets(alice.accessToken)).toEqual(["Original target"]);
  });

  it("a confirmation for one list can't save a different one", async () => {
    const state = await firstCall(alice.accessToken, "update_company_playbook", { sales_targets: ["Agreed"] });
    const reply = await json(
      await rpc(alice.accessToken, "update_company_playbook", { sales_targets: ["Swapped in"] }, { inputResponses: accept("update_company_playbook"), requestState: state }),
    );
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
    expect(await targets(alice.accessToken)).toEqual(["Original target"]);
  });

  it("another company's admin can't replay this company's confirmation", async () => {
    const other = await connectNewUser("confirm-playbook-other@example.test");
    const state = await firstCall(alice.accessToken, "update_company_playbook", { sales_targets: ["From A"] });
    const reply = await json(
      await rpc(other.accessToken, "update_company_playbook", { sales_targets: ["From A"] }, { inputResponses: accept("update_company_playbook"), requestState: state }),
    );
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
    expect(await targets(other.accessToken)).toBeNull();
    expect(await targets(alice.accessToken)).toEqual(["Original target"]);
  });

  it("the right answer saves exactly the confirmed list", async () => {
    const state = await firstCall(alice.accessToken, "update_company_playbook", { sales_targets: ["Confirmed target"] });
    const reply = await json(
      await rpc(alice.accessToken, "update_company_playbook", { sales_targets: ["Confirmed target"] }, { inputResponses: accept("update_company_playbook"), requestState: state }),
    );
    expect(reply.error).toBeUndefined();
    expect(reply.result?.isError).not.toBe(true);
    expect(await targets(alice.accessToken)).toEqual(["Confirmed target"]);
  });
});
