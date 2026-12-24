// The confirmation gate. Tools that take something away, overwrite something or
// commit the company to spend money (approve_purchase_order) run only after
// the signed-in person approves that exact call on a page this server shows.
//
//   1st call   nothing changes. A pending approval row goes into D1, and the
//              person is sent to /approve?id=...
//                app can open links itself: URL-mode elicitation, with a sealed
//                requestState that remembers the approval
//                any other app: the link in plain text, plus the approval id
//   the page   needs the person's own session cookie. Only pressing Approve
//              there sets approved_at. A model has no such cookie, so it can
//              never say yes for them.
//   2nd call   uses the approval up in one UPDATE, which works only if it is
//              approved, unused, unexpired, and for this company, person, tool
//              and these arguments.
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  type CallToolResult,
  CLIENT_CAPABILITIES_META_KEY,
  type InputRequiredResult,
  type ServerContext,
  createRequestStateCodec,
  inputRequired,
} from "@modelcontextprotocol/server";
import { getAuth } from "./auth";
import { tenantOf } from "./tenant-context";

export const APPROVAL_TTL_SECONDS = 300; // five minutes to press Approve and retry

// Optional on each gated tool: the second call, in an app that got a plain link.
export const ConfirmTokenSchema = z
  .string()
  .max(64)
  .optional()
  .describe("Only for a second call, after the user approved the link the first call returned. Send the approval id from that reply unchanged, with the same arguments.");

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

// What the sealed requestState remembers. The codec signs it (HMAC), gives it
// an expiry, and ties it to the company and person of the verified token, so a
// state sealed for one is refused for another.
interface SealedState {
  tool: string;
  argsHash: string;
  approvalId: string;
}
let codec: ReturnType<typeof createRequestStateCodec<SealedState>> | undefined;
// Built on first use: env isn't available when the module loads. It holds a
// key, never a request's data.
export function stateCodec() {
  codec ??= createRequestStateCodec<SealedState>({
    key: env.REQUEST_STATE_KEY,
    ttlSeconds: APPROVAL_TTL_SECONDS,
    bind: (ctx) => {
      const { orgId, userId } = tenantOf(ctx);
      return `${orgId}\u0000${userId}`;
    },
  });
  return codec;
}

// Does this app say it can open a page for the user (URL-mode elicitation)?
function canOpenUrl(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const elicitation = (envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: object } | undefined)?.elicitation;
  return elicitation !== undefined && "url" in elicitation;
}

function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function refused(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }], structuredContent: { confirmed: false } };
}

export type Gate = { ok: true } | { ok: false; reply: CallToolResult | InputRequiredResult };

// Call at the top of a gated tool, after its role check.
export async function confirmFirst(
  ctx: ServerContext,
  opts: { tool: string; args: unknown; summary: string; confirmToken?: string },
): Promise<Gate> {
  const { orgId, userId } = tenantOf(ctx);
  const hash = await argsHash(opts.args);
  const now = Date.now();

  // The approval this call says it has: from the sealed state, or the plain id.
  // (The SDK has already refused a state we didn't seal: src/index.ts.)
  const state = ctx.mcpReq.requestState<SealedState>();
  if (state !== undefined && (state.tool !== opts.tool || state.argsHash !== hash)) {
    return { ok: false, reply: refused("Nothing was changed: that approval belongs to a different request. Start again.") };
  }
  const approvalId = state?.approvalId ?? opts.confirmToken;

  if (approvalId === undefined) {
    const id = randomId();
    await env.AUTH_DB.prepare("INSERT INTO tool_approvals (id, org_id, user_id, tool, args_hash, summary, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, orgId, userId, opts.tool, hash, opts.summary, now + APPROVAL_TTL_SECONDS * 1000)
      .run();
    const url = `${env.BETTER_AUTH_URL}/approve?id=${id}`;
    if (canOpenUrl(ctx)) {
      return {
        ok: false,
        reply: inputRequired({
          inputRequests: { approve: inputRequired.elicitUrl({ message: `${opts.summary} Open the page and press Approve, then come back and continue.`, url }) },
          requestState: await stateCodec().mint({ tool: opts.tool, argsHash: hash, approvalId: id }, ctx),
        }),
      };
    }
    return {
      ok: false,
      reply: {
        isError: true,
        content: [{
          type: "text",
          text: `${opts.summary}\n\nNothing has changed yet. Ask the user to open this link, sign in if asked, and press Approve: ${url}\n\nOnly after the user says they approved it, call this tool again with the same arguments and confirm_token "${id}". The link expires in five minutes.`,
        }],
        structuredContent: { confirmation_required: true, approval_url: url, confirm_token: id },
      },
    };
  }

  const result = await env.AUTH_DB
    .prepare("UPDATE tool_approvals SET used_at = ? WHERE id = ? AND org_id = ? AND user_id = ? AND tool = ? AND args_hash = ? AND approved_at IS NOT NULL AND used_at IS NULL AND expires_at > ?")
    .bind(now, approvalId, orgId, userId, opts.tool, hash, now)
    .run();
  if ((result.meta?.changes ?? 0) === 1) return { ok: true };
  return { ok: false, reply: refused("Nothing was changed: the user has not approved this exact request on the page, or the approval was used or has expired. Ask the user to press Approve on the page. If five minutes have passed, call this tool again without confirm_token to get a new link.") };
}

// ---- The approval page (GET shows it, POST approves it) ----

export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

export function htmlPage(title: string, body: string, status = 200): Response {
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5}button{font-size:1rem;padding:.5rem 1.25rem}pre{white-space:pre-wrap;background:#f4f4f4;padding:1rem;border-radius:6px}</style>
</head><body><h1>${esc(title)}</h1>${body}</body></html>`;
  return new Response(doc, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" } });
}

export async function handleApprove(request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, POST" } });
  }
  // The approval is the user's own act, so it needs their session (the same
  // sign-in as the connector). A model's tool call carries no session cookie.
  const session = await getAuth().api.getSession({ headers: request.headers }).catch(() => null);
  if (!session) {
    return htmlPage("Sign in first", `<p><a href="/sign-in">Sign in</a>, then open the approval link again.</p>`, 401);
  }
  const userId = session.user.id;
  const db = env.AUTH_DB;

  if (request.method === "GET") {
    const id = new URL(request.url).searchParams.get("id") ?? "";
    const row = await db
      .prepare("SELECT summary, user_id, approved_at, used_at, expires_at FROM tool_approvals WHERE id = ?")
      .bind(id)
      .first<{ summary: string; user_id: string; approved_at: number | null; used_at: number | null; expires_at: number }>();
    if (!row || row.user_id !== userId || row.used_at !== null || row.expires_at <= Date.now()) {
      return htmlPage("This approval is not available", "<p>It has expired, was already used, or was not made for your account. Ask in the chat to start the change again.</p>", 404);
    }
    if (row.approved_at !== null) {
      return htmlPage("Already approved", "<p>You have approved this. Go back to the chat and say so.</p>");
    }
    return htmlPage(
      "Approve this change?",
      `<pre>${esc(row.summary)}</pre>
       <p>Nothing changes until you press Approve. Press nothing if you did not ask for this.</p>
       <form method="POST" action="/approve"><input type="hidden" name="id" value="${esc(id)}"><button type="submit">Approve</button></form>`,
    );
  }

  // POST: set approved_at, only for this user's own pending, unexpired request.
  const form = await request.formData().catch(() => null);
  const id = String(form?.get("id") ?? "");
  const result = await db
    .prepare("UPDATE tool_approvals SET approved_at = ? WHERE id = ? AND user_id = ? AND approved_at IS NULL AND used_at IS NULL AND expires_at > ?")
    .bind(Date.now(), id, userId, Date.now())
    .run();
  if ((result.meta?.changes ?? 0) === 1) {
    return htmlPage("Approved", "<p>Thanks. Go back to the chat and say you approved it.</p>");
  }
  return htmlPage("This approval is not available", "<p>It has expired, was already used, or was not made for your account. Ask in the chat to start the change again.</p>", 404);
}
