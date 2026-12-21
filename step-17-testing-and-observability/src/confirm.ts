// Step 16, instruction 4: confirmations for destructive tools.
//
// Six tools change data in ways a user can't easily undo (remove_member,
// clear_draft, set_monthly_sales_target, update_company_settings,
// add_policy_document and, from step 17, update_company_playbook). Before any of them runs, the user confirms what will
// happen. Two ways, depending on the client:
//
//   elicitation (form mode): the tool returns input_required with a form that
//     asks the user to type the word the tool names. The retry carries the
//     answer and a requestState. The SDK checks the requestState first (see
//     the requestState.verify hook in src/index.ts).
//   fallback (no elicitation): the first call returns a summary and a
//     confirm_token. The second call sends it back as an argument.
//
// The sealed state binds: the company and user (through the codec's bind), the
// tool name, a hash of the arguments, and an expiry (through the codec's TTL).
// Change any of them and the state is refused.
import { acceptedContent, createRequestStateCodec, inputRequired, type CallToolResult, type InputRequiredResult, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { type TenantContext } from "./tenant-context";

export const CONFIRM_KEY = "confirm";
export const CONFIRM_TTL_SECONDS = 300; // five minutes to answer

// The payload sealed inside requestState (or confirm_token).
export interface ConfirmState {
  tool: string;
  argsHash: string;
}

// Optional on each destructive tool, for the fallback's second call.
export const ConfirmTokenSchema = z
  .string()
  .max(4000)
  .optional()
  .describe("Only for a second call after the server returned a confirm_token: send it back unchanged, with the same arguments.");

// The bind value: the company and the user, from the verified token. Our
// bind function puts exactly these two into the seal, as a string, so a state
// minted for one company and user is refused for another.
function bindOf(ctx: ServerContext): string {
  const tenant = (ctx.http?.authInfo?.extra as { tenant?: TenantContext } | undefined)?.tenant;
  if (!tenant) throw new Error("no tenant on this request");
  return `${tenant.orgId}\u0000${tenant.userId}`;
}

let codec: ReturnType<typeof createRequestStateCodec<ConfirmState>> | undefined;
// Built on first use: env is not available at module load in a Worker.
export function confirmCodec() {
  codec ??= createRequestStateCodec<ConfirmState>({
    key: env.REQUEST_STATE_KEY,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    bind: bindOf,
  });
  return codec;
}

// A stable JSON text (keys sorted), so the same arguments always hash the same.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export async function argsHash(args: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(args));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function refused(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }], structuredContent: { confirmed: false } };
}

export type Gate = { ok: true } | { ok: false; reply: CallToolResult | InputRequiredResult };

// Call at the top of a destructive tool, after its role check. Returns ok
// only when the user has confirmed this exact call.
export async function confirmFirst(
  ctx: ServerContext,
  opts: { tool: string; args: unknown; word: string; summary: string; elicits: boolean; confirmToken?: string },
): Promise<Gate> {
  const hash = await argsHash(opts.args);
  const c = confirmCodec();

  // 1. An elicitation retry: the SDK has already verified requestState, so the
  //    payload is genuine and unexpired. Check it is for this tool and these
  //    arguments, then the user's typed answer.
  const state = ctx.mcpReq.requestState<ConfirmState>();
  if (state !== undefined) {
    if (state.tool !== opts.tool || state.argsHash !== hash) return { ok: false, reply: refused("Nothing was changed: the confirmation is for a different request. Start again.") };
    const answer = acceptedContent<{ typed: string }>(ctx.mcpReq.inputResponses, CONFIRM_KEY);
    if (answer?.typed === opts.word) return { ok: true };
    return { ok: false, reply: refused(`Nothing was changed: type "${opts.word}" exactly to confirm.`) };
  }

  // 2. A fallback second call: the token is an argument, so we verify it here.
  if (opts.confirmToken !== undefined) {
    let state2: ConfirmState;
    try {
      state2 = await c.verify(opts.confirmToken, ctx);
    } catch {
      return { ok: false, reply: refused("Nothing was changed: the confirmation has expired or is not valid. Call again to get a new one.") };
    }
    if (state2.tool === opts.tool && state2.argsHash === hash) return { ok: true };
    return { ok: false, reply: refused("Nothing was changed: the confirmation is for a different request. Call again to get a new one.") };
  }

  // 3. The first call. Ask in a form, or hand back a token for the second call.
  const token = await c.mint({ tool: opts.tool, argsHash: hash }, ctx);
  if (opts.elicits) {
    return {
      ok: false,
      reply: inputRequired({
        inputRequests: {
          [CONFIRM_KEY]: inputRequired.elicit({
            message: `${opts.summary}\n\nTo confirm, type "${opts.word}" below. Anything else cancels.`,
            requestedSchema: z.object({ typed: z.string().max(200).describe(`Type "${opts.word}" to confirm.`) }),
          }),
        },
        requestState: token,
      }),
    };
  }
  return {
    ok: false,
    // isError: the tool's output schema has no room for a token, and the SDK
    // skips output validation for error results. Nothing has changed yet.
    reply: {
      isError: true,
      content: [{ type: "text", text: `${opts.summary}\n\nNothing has changed yet. To confirm, call this tool again with the same arguments and confirm_token "${token}".` }],
      structuredContent: { confirmation_required: true, confirm_token: token },
    },
  };
}
