// The write rate limit (step 11, instruction 5): at most WRITE_LIMIT write-tool
// calls per person per company in any WRITE_WINDOW_MS. The count lives in the
// caller's own UserState Durable Object (src/user-state.ts, takeWriteSlot),
// so it is exact even when calls arrive together, and it is per person: one
// busy user never slows down a colleague or another company.
//
// It is applied in ONE place, limitWriteTools, to every tool that is not
// marked readOnlyHint: true. A write tool added later is limited without
// anyone remembering to add a check, and a tool with no annotations at all is
// treated as a write (the safe default). test/rate-limit.test.ts lists every
// non-read-only tool and checks that each one is refused when the limit is hit.
import type { McpServer } from "@modelcontextprotocol/server";
import { errorCode, logEvent } from "./log";
import { type HandlerContext, tenantOf } from "./tenant-context";
import { WRITE_LIMIT, WRITE_WINDOW_MS, userStateOf } from "./user-state";

export const RATE_LIMITED = "RATE_LIMITED";

// The refusal the model reads: what happened, when to try again, and that
// nothing was changed. isError makes it a tool error the model can recover
// from (not a protocol failure); structuredContent gives the same facts as
// fields, so a client can show a countdown.
export function rateLimited(retryAfterSeconds: number) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `You've made ${WRITE_LIMIT} changes in the last minute. Try again in ${retryAfterSeconds} second(s); retrying sooner will be refused too. Nothing was changed.`,
      },
    ],
    structuredContent: { code: RATE_LIMITED, limit: WRITE_LIMIT, windowSeconds: WRITE_WINDOW_MS / 1000, retryAfterSeconds },
  };
}

// Takes one write slot for the caller. Returns null if the call may go on, or
// the result to send back instead.
async function refusalIfLimited(tool: string, ctx: HandlerContext) {
  const { orgId } = tenantOf(ctx);
  let slot;
  try {
    slot = await userStateOf(ctx).takeWriteSlot();
  } catch (err) {
    // Fails CLOSED: a limit nobody can check is no limit.
    logEvent({ event: "rate_limit", tool, orgId, outcome: "user_state_error", code: errorCode(err) });
    return {
      isError: true,
      content: [{ type: "text" as const, text: "The server couldn't check the write limit, so nothing was changed. Wait a moment and try the same call again." }],
    };
  }
  if (slot.ok) return null;
  logEvent({ event: "rate_limit", tool, orgId, outcome: "limited" });
  return rateLimited(slot.retryAfterSeconds);
}

// The SDK's registerTool is generic over every schema, so a wrapper can't
// repeat its exact type; this is the part we use. The handler gets the
// arguments (already checked by the tool's Zod schema) and then the context,
// which is always the last argument.
type AnyRegister = (
  name: string,
  config: { annotations?: { readOnlyHint?: boolean } },
  handler: (...args: unknown[]) => unknown,
) => unknown;

// Called once in createServer, before any tool is registered. Each request
// has its own McpServer, so this changes nothing outside the request.
// Order in a write call: the SDK checks the input against the Zod schema,
// THEN this limit, THEN the tool's own role checks and work. So a malformed
// call costs no slot, and a refused call costs no work.
export function limitWriteTools(server: McpServer): void {
  const register = server.registerTool.bind(server) as unknown as AnyRegister;
  const limited: AnyRegister = (name, config, handler) => {
    if (config.annotations?.readOnlyHint === true) return register(name, config, handler);
    return register(name, config, async (...args: unknown[]) => {
      const ctx = args[args.length - 1] as HandlerContext;
      return (await refusalIfLimited(name, ctx)) ?? handler(...args);
    });
  };
  server.registerTool = limited as unknown as McpServer["registerTool"];
}
