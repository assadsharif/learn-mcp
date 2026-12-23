// Step 18, R2: destructive tools run only after the signed-in user approves
// them on a page this server shows. Replaces the step 16 form and token
// fallback, which ChatGPT could answer on the model's own yes (SECURITY.md R2).
//
// Seven tools change data in ways a user can't easily undo (remove_member,
// clear_draft, set_monthly_sales_target, update_company_settings,
// add_policy_document, update_company_playbook, and the confirmed order steps).
// Each one calls confirmFirst at the top:
//
//   1st call: no approval id yet. We store a pending approval row in D1 and
//     return a link (/approve?id=...) and the id. Nothing changes.
//   the user opens the link, signs in as themselves, and presses Approve. Only
//     that POST, carrying their session cookie, sets approved_at.
//   2nd call: the tool sends the id back as confirm_token. We consume the row
//     in one UPDATE, which succeeds only if the row is approved, unused,
//     unexpired, and matches this company, this user, this tool and these
//     arguments. A model can't approve: it has no session cookie.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { type CallToolResult, type ServerContext, createRequestStateCodec } from "@modelcontextprotocol/server";
import { getAuth } from "./auth";
import { type TenantContext } from "./tenant-context";

export const APPROVAL_TTL_SECONDS = 300; // five minutes to press Approve and retry

// Optional on each destructive tool. The second call sends the approval id back.
export const ConfirmTokenSchema = z
  .string()
  .max(64)
  .optional()
  .describe("Only for a second call, after the user approved the link the first call returned. Send the approval id from that reply unchanged, with the same arguments.");

function tenantOf(ctx: ServerContext): TenantContext {
  const tenant = (ctx.http?.authInfo?.extra as { tenant?: TenantContext } | undefined)?.tenant;
  if (!tenant) throw new Error("no tenant on this request");
  return tenant;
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

// Step 20: the sealed requestState from step 16, back for the two questions in
// src/ask.ts. The codec signs the payload (HMAC), gives it an expiry, and ties
// it to the company and person of the verified token, so a state sealed for one
// is refused for another. The seven destructive tools still use the page below.
export interface SealedState {
  tool: string;
  argsHash: string;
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

function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function refused(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }], structuredContent: { confirmed: false } };
}

export type Gate = { ok: true } | { ok: false; reply: CallToolResult };

// Call at the top of a destructive tool, after its role check. Returns ok only
// when the user has approved this exact call on the page, and consumes that
// approval so it can't be used twice.
export async function confirmFirst(
  ctx: ServerContext,
  opts: { tool: string; args: unknown; summary: string; confirmToken?: string },
): Promise<Gate> {
  const tenant = tenantOf(ctx);
  const hash = await argsHash(opts.args);
  const db = env.AUTH_DB;
  const now = Date.now();

  // 1. The first call: record a pending approval and send the user to the page.
  if (opts.confirmToken === undefined) {
    const id = randomId();
    await db
      .prepare("INSERT INTO tool_approvals (id, org_id, user_id, tool, args_hash, summary, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, tenant.orgId, tenant.userId, opts.tool, hash, opts.summary, now + APPROVAL_TTL_SECONDS * 1000)
      .run();
    const url = `${env.BETTER_AUTH_URL}/approve?id=${id}`;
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

  // 2. The second call: consume the approval in one statement. It succeeds
  //    only for this company, user, tool and argument set, once, while unexpired.
  const result = await db
    .prepare("UPDATE tool_approvals SET used_at = ? WHERE id = ? AND org_id = ? AND user_id = ? AND tool = ? AND args_hash = ? AND approved_at IS NOT NULL AND used_at IS NULL AND expires_at > ?")
    .bind(now, opts.confirmToken, tenant.orgId, tenant.userId, opts.tool, hash, now)
    .run();
  if ((result.meta?.changes ?? 0) === 1) return { ok: true };
  return { ok: false, reply: refused("Nothing was changed: the user has not approved this exact request on the page, or the approval was used or has expired. Send the user the approval link again and wait for them to press Approve.") };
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
      return htmlPage("This approval is not available", "<p>It has expired, was already used, or was not made for your account. Ask Claude to start the change again.</p>", 404);
    }
    if (row.approved_at !== null) {
      return htmlPage("Already approved", "<p>You have approved this. Go back to Claude and say so.</p>");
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
    return htmlPage("Approved", "<p>Thanks. Go back to Claude and tell it you approved the change.</p>");
  }
  return htmlPage("This approval is not available", "<p>It has expired, was already used, or was not made for your account. Ask Claude to start the change again.</p>", 404);
}
