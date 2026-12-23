// Asking the user something inside a tool call (step 20): elicitation with the
// stateless input_required pattern. The tool returns the question together
// with a sealed requestState (src/confirm.ts); the app shows it, and calls the
// tool again with the answer and that state. Two questions use it:
//
//   askCost     a FORM: "this uses 60 of your 200 monthly calls. Go ahead?"
//   askToPay    a URL: opens Stripe's page. Never a form for card details.
//
// The seal ties the answer to this company, person, tool and arguments for
// five minutes, so an answer can't be moved to another call.
import { type CallToolResult, CLIENT_CAPABILITIES_META_KEY, type InputRequiredResult, type ServerContext, acceptedContent, inputRequired } from "@modelcontextprotocol/server";
import { z } from "zod";
import { argsHash, stateCodec, type SealedState } from "./confirm";

// Which kinds of question this app says it can show. Elicitation with no mode
// named means form only.
function elicitationOf(ctx: ServerContext): object | undefined {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  return (envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: object } | undefined)?.elicitation;
}
export function canAskInForm(ctx: ServerContext): boolean {
  const e = elicitationOf(ctx);
  return e !== undefined && ("form" in e || Object.keys(e).length === 0);
}
export function canOpenUrl(ctx: ServerContext): boolean {
  const e = elicitationOf(ctx);
  return e !== undefined && "url" in e;
}

const YES = "confirm";
const PAY = "checkout";
const YesSchema = z.object({ confirm: z.boolean().describe("Turn on to go ahead. Leave off to cancel.") });

const says = (text: string, isError = true): CallToolResult => ({ ...(isError ? { isError } : {}), content: [{ type: "text", text }] });

// Is this call the answer to a question we asked for exactly this call? The
// SDK has already refused a state we didn't seal, or one that expired (the
// requestState.verify hook in src/index.ts).
async function isAnswer(ctx: ServerContext, tool: string, args: unknown): Promise<"no" | "yes" | "other_call"> {
  const state = ctx.mcpReq.requestState<SealedState>();
  if (state === undefined) return "no";
  return state.tool === tool && state.argsHash === (await argsHash(args)) ? "yes" : "other_call";
}
const seal = async (ctx: ServerContext, tool: string, args: unknown) => stateCodec().mint({ tool, argsHash: await argsHash(args) }, ctx);

const OTHER_CALL = "Nothing was done: that answer belongs to a different request. Start again.";

export type Asked = { ok: true } | { ok: false; reply: CallToolResult | InputRequiredResult };

export async function askCost(ctx: ServerContext, opts: { tool: string; args: unknown; message: string }): Promise<Asked> {
  const answered = await isAnswer(ctx, opts.tool, opts.args);
  if (answered === "other_call") return { ok: false, reply: says(OTHER_CALL) };
  if (answered === "yes") {
    // Closing the form, or leaving the box off, is a no.
    if (acceptedContent(ctx.mcpReq.inputResponses, YES, YesSchema)?.confirm === true) return { ok: true };
    return { ok: false, reply: says("Nothing was started, because you didn't confirm it. No report calls were used.") };
  }
  return {
    ok: false,
    reply: inputRequired({
      inputRequests: { [YES]: inputRequired.elicit({ message: opts.message, requestedSchema: YesSchema }) },
      requestState: await seal(ctx, opts.tool, opts.args),
    }),
  };
}

// Before a Checkout session exists: has the user already answered? Null means
// not asked yet, so make a session and call askToPay.
export async function payAnswer(ctx: ServerContext, tool: string, args: unknown): Promise<CallToolResult | null> {
  const answered = await isAnswer(ctx, tool, args);
  if (answered === "no") return null;
  if (answered === "other_call") return says(OTHER_CALL);
  const response = ctx.mcpReq.inputResponses?.[PAY] as { action?: unknown } | undefined;
  // "accept" means they agreed to open the page, NOT that they paid.
  return response?.action === "accept"
    ? says("The payment page was opened. The plan changes only once Stripe confirms the payment, so check it with get_my_plan.", false)
    : says("The payment page wasn't opened. The plan was not changed.");
}

export async function askToPay(ctx: ServerContext, tool: string, args: unknown, message: string, url: string): Promise<InputRequiredResult> {
  return inputRequired({
    inputRequests: { [PAY]: inputRequired.elicitUrl({ message, url }) },
    requestState: await seal(ctx, tool, args),
  });
}
