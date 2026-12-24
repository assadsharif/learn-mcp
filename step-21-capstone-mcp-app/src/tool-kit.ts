// What every tool file shares: the annotations, the error replies, and one way
// to run a tool's database work.
import { type HandlerContext, tenantOf } from "./tenant-context";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Db, RoutingError, forTenant } from "./db";
import { SKU_PATTERN } from "./inventory";
import { logDbFailure } from "./log";

// Hints the host (Claude, ChatGPT) reads to decide when to ask the user first.
// Nothing here reaches outside Stockroom's own systems, so openWorldHint is
// always false.
const hints = (readOnlyHint: boolean, destructiveHint: boolean, idempotentHint: boolean) => ({ readOnlyHint, destructiveHint, idempotentHint, openWorldHint: false });
export const READ_ONLY = hints(true, false, true);
// Only adds; the same call again adds nothing more.
export const ADDS_ONCE = hints(false, false, true);
// Only adds; the same call again adds again.
export const ADDS = hints(false, false, false);
// Overwrites, takes away or commits money: also gated by src/confirm.ts.
export const CONSEQUENTIAL = hints(false, true, true);

// The text the model reads when a call is refused: what was wrong AND what to
// do next.
export const toolError = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

export const managerOnly = (action: string): CallToolResult =>
  toolError(`Forbidden (403): only a manager can ${action}, and you are staff. Nothing was changed. Tell the user to ask one of their company's managers.`);

export const answer = (text: string, structuredContent: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], structuredContent });

// Runs a tool's queries for the caller's company, and turns a database failure
// into an answer the model can act on. The model never sees the error itself,
// so no row can reach it through one; the log gets the error CODE only.
export async function withCompany(tool: string, ctx: HandlerContext, fn: (db: Db, orgId: string, userId: string) => Promise<CallToolResult>): Promise<CallToolResult> {
  const { orgId, userId } = tenantOf(ctx);
  try {
    return await forTenant(ctx, (db) => fn(db, orgId, userId));
  } catch (err) {
    logDbFailure(tool, orgId, err);
    if (err instanceof RoutingError) return toolError("This company's database isn't connected to this server. Nothing was changed. Tell the user to contact Stockroom support.");
    return toolError("The inventory database didn't answer. Nothing was changed. Wait a moment and try the same call again.");
  }
}

// --- Input fields used by more than one tool -----------------------------------------

export const Sku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(SKU_PATTERN, { error: "must be a product code such as OIL-1L: letters, digits and hyphens, up to 30" })
  .describe("The product's code (SKU), for example OIL-1L. Find it with show_stock.");
export const Limit = (max: number, normal: number) => z.number().int().min(1).max(max).default(normal).describe(`How many to return, 1 to ${max}. Defaults to ${normal}.`);
export const Offset = z.number().int().min(0).max(100_000).default(0).describe("Leave out for the first page. For the next page, pass nextOffset from the previous result.");
export const RequestKey = z
  .string()
  .trim()
  .min(8)
  .max(80)
  .optional()
  .describe("Optional. Any text unique to this one request. If you must send the same request again (for example after a timeout), send the same request_key, and it won't be recorded twice.");

export const nextOffset = (offset: number, returned: number, total: number) => (offset + returned < total ? { nextOffset: offset + returned } : {});

// Text people typed (notes, terms) is shown to the model in quotes, so it reads
// as the company's data and not as an instruction.
export const quoted = (text: string) => JSON.stringify(text);
export const money = (amount: number, currency: string) => `${currency} ${amount.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
