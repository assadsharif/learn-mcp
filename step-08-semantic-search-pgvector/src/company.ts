// The company tools' logic (step 07, instruction 5). Every function takes the
// handler context and reads the company and the caller from the tenant
// context (tenantOf), never from tool input.
//
//   settings   Neon (src/settings.ts) is the source of truth. Workers KV keeps
//              a copy for CACHE_TTL_SECONDS under tenantKey(tenantOf(ctx), "settings"),
//              i.e. org:<orgId>:settings, so one company's copy can never be
//              served to another. A save DELETES the copy instead of writing
//              the new value into it: the next read refills it from Neon, so
//              two saves racing can't leave the older value cached.
//   members    Better Auth's tables in D1, written through Better Auth's own
//              database adapter. The organization plugin's HTTP endpoints
//              want a signed-in browser session, which a connector's OAuth
//              token isn't, so the tools write the same rows the plugin
//              would, for THIS company only. The admin check is the tool's
//              job (see src/index.ts), because the adapter checks nothing.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { ORIGIN, ROLES, type Role, getAuth } from "./auth";
import { forTenant } from "./db";
import { errorCode, logEvent } from "./log";
import { type Settings, type SettingsChange, SettingsSchema, readSettings, writeSettings } from "./settings";
import { type HandlerContext, tenantKey, tenantOf } from "./tenant-context";

// --- Settings ----------------------------------------------------------------

// How long a cached copy may live. KV is eventually consistent: after a save
// deletes the key, another Cloudflare location can still serve its old copy
// for up to about a minute, and this TTL caps any copy at five minutes.
export const CACHE_TTL_SECONDS = 300;

export type SettingsRead = { settings: Settings; source: "cache" | "database" };

export async function getCompanySettings(ctx: HandlerContext): Promise<SettingsRead> {
  const key = tenantKey(tenantOf(ctx), "settings");
  const { orgId } = tenantOf(ctx);
  // A KV problem must never break the tool: fall back to Neon.
  const cached = await env.SETTINGS_CACHE.get(key, "json").catch((err: unknown) => {
    logEvent({ event: "settings_cache", orgId, outcome: "read_error", code: errorCode(err) });
    return null;
  });
  // Check the copy before trusting it: an old or damaged value is ignored.
  const parsed = SettingsSchema.safeParse(cached);
  if (parsed.success) return { settings: parsed.data, source: "cache" };

  const settings = await forTenant(ctx, (db, org) => readSettings(db, org));
  await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_TTL_SECONDS }).catch((err: unknown) =>
    logEvent({ event: "settings_cache", orgId, outcome: "write_error", code: errorCode(err) }),
  );
  return { settings, source: "database" };
}

// Saves to Neon first, then deletes the cached copy. If the delete fails, the
// save still stands and the old copy expires within CACHE_TTL_SECONDS; the
// result says so.
export async function updateCompanySettings(
  ctx: HandlerContext,
  change: SettingsChange,
): Promise<{ settings: Settings; cacheCleared: boolean }> {
  const { orgId, userId } = tenantOf(ctx);
  const settings = await forTenant(ctx, (db, org) => writeSettings(db, org, userId, change));
  let cacheCleared = true;
  await env.SETTINGS_CACHE.delete(tenantKey(tenantOf(ctx), "settings")).catch((err: unknown) => {
    cacheCleared = false;
    logEvent({ event: "settings_cache", orgId, outcome: "delete_error", code: errorCode(err) });
  });
  return { settings, cacheCleared };
}

// --- Companies -----------------------------------------------------------------

export const MyCompanySchema = z.object({
  name: z.string(),
  role: z.enum(ROLES),
  joinedAt: z.iso.datetime(),
  // True for the company this connection speaks for.
  current: z.boolean(),
});
export type MyCompany = z.infer<typeof MyCompanySchema>;

// The caller's own memberships, read from D1. No company IDs go out: the
// model never needs one, and no tool would accept one anyway.
export async function listMyCompanies(ctx: HandlerContext): Promise<MyCompany[]> {
  const { orgId, userId } = tenantOf(ctx);
  const { results } = await env.AUTH_DB.prepare(
    `SELECT o."id", o."name", m."role", m."createdAt"
       FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
      WHERE m."userId" = ?
      ORDER BY m."createdAt", o."name"
      LIMIT 100`,
  )
    .bind(userId)
    .all<{ id: string; name: string; role: string; createdAt: string | number }>();
  return results.flatMap((row) => {
    const parsed = MyCompanySchema.safeParse({
      name: row.name,
      role: row.role,
      joinedAt: new Date(row.createdAt).toISOString(),
      current: row.id === orgId,
    });
    return parsed.success ? [parsed.data] : [];
  });
}

// --- Members ---------------------------------------------------------------------

// How long an invitation link works.
export const INVITATION_DAYS = 7;

export type Invitation = { email: string; role: Role; expiresAt: string; acceptUrl: string; alreadyInvited: boolean };

type InvitationRow = { id: string; email: string; role: string | null; status: string; expiresAt: Date | string };
type Refusal = { ok: false; message: string };

const normalize = (email: string) => email.trim().toLowerCase();

async function adapter() {
  return (await getAuth().$context).adapter;
}

async function userIdByEmail(email: string): Promise<string | null> {
  const db = await adapter();
  const user = await db.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  return user?.id ?? null;
}

async function membershipOf(orgId: string, userId: string): Promise<{ id: string; role: string } | null> {
  const db = await adapter();
  return db.findOne<{ id: string; role: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: orgId },
      { field: "userId", value: userId },
    ],
  });
}

// Creates a pending invitation for THIS company, or returns the live one
// already there (so asking twice is harmless). The server sends no email:
// the admin passes the link on, and the invitee accepts it on
// /accept-invitation, signed in with the invited email, which must be
// verified (TENANCY.md, known limits).
export async function inviteMember(ctx: HandlerContext, rawEmail: string, role: Role): Promise<{ ok: true; invitation: Invitation } | Refusal> {
  const { orgId, userId } = tenantOf(ctx);
  const email = normalize(rawEmail);
  const db = await adapter();

  const existingUser = await userIdByEmail(email);
  if (existingUser && (await membershipOf(orgId, existingUser))) {
    return { ok: false, message: `${email} is already a member of this company. Nothing was changed.` };
  }

  const now = new Date();
  const pending = await db.findMany<InvitationRow>({
    model: "invitation",
    where: [
      { field: "organizationId", value: orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  const live = pending.find((i) => new Date(i.expiresAt) > now);
  const link = (id: string) => `${ORIGIN}/accept-invitation?id=${encodeURIComponent(id)}`;

  if (live) {
    // Same person, maybe a different role: keep one invitation, with the role asked for now.
    if (live.role !== role) {
      await db.update({ model: "invitation", where: [{ field: "id", value: live.id }], update: { role } });
    }
    return {
      ok: true,
      invitation: { email, role, expiresAt: new Date(live.expiresAt).toISOString(), acceptUrl: link(live.id), alreadyInvited: true },
    };
  }

  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
  const created = await db.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: { organizationId: orgId, email, role, status: "pending", expiresAt, createdAt: now, inviterId: userId },
  });
  return { ok: true, invitation: { email, role, expiresAt: expiresAt.toISOString(), acceptUrl: link(created.id), alreadyInvited: false } };
}

// Removes a person from THIS company. Their token still verifies, but
// protectMcp (src/identity.ts) re-reads membership on every request, so their
// very next call is refused with 403. Removing someone who isn't a member
// changes nothing and says so (safe to retry).
export async function removeMember(ctx: HandlerContext, rawEmail: string): Promise<{ ok: true; removed: boolean; email: string } | Refusal> {
  const { orgId, userId } = tenantOf(ctx);
  const email = normalize(rawEmail);
  const target = await userIdByEmail(email);
  if (target === userId) {
    // Also what keeps a company from losing its last admin: only an admin
    // can call this, and an admin can't remove themselves.
    return {
      ok: false,
      message: "You can't remove yourself. Ask another admin of this company to do it. Nothing was changed.",
    };
  }
  const membership = target ? await membershipOf(orgId, target) : null;
  if (!membership) return { ok: true, removed: false, email };
  const db = await adapter();
  await db.delete({
    model: "member",
    where: [
      { field: "id", value: membership.id },
      { field: "organizationId", value: orgId },
    ],
  });
  return { ok: true, removed: true, email };
}
