// The two companies the tests use, side by side in the SAME tables, which is
// where isolation is hardest: only the company set for each transaction keeps
// them apart.
//
//   A  the "karachi" sample.  aManager, aStaff
//   B  the "bolan" sample.    bManager
//
// Every name of B's carries the word "Bolan", so any trace of B in an answer to
// A is easy to spot. They share the code OIL-1L and the order number PO-0001 on
// purpose. Each test file builds its own pair, so every email carries its tag.
import { env } from "cloudflare:workers";
import { seedCompany } from "../../scripts/seed.ts";
import type { Role } from "../../src/tenant-context";
import { type Connected, connectNewUser, signUp, tokenFor } from "../oauth";
import { withOwnerDb } from "../owner-db";

export const B_MARKER = "bolan";

export type Person = Connected & { email: string };
export type Companies = { aManager: Person; aStaff: Person; bManager: Person };

// Signs up a new person and adds them to a company. (Everyone also gets a
// company of their own when they sign up.)
export async function addPerson(orgId: string, email: string, role: Role): Promise<Person> {
  const { userId, cookie } = await signUp(email);
  await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
  return { userId, cookie, email, orgId, accessToken: await tokenFor(userId, orgId) };
}

export const setRole = (p: Person, role: string) =>
  env.AUTH_DB.prepare(`UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?`).bind(role, p.orgId, p.userId).run();
export const removePerson = (p: Person) => env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "organizationId" = ? AND "userId" = ?`).bind(p.orgId, p.userId).run();

export async function twoCompanies(tag: string): Promise<Companies> {
  const manager = async (name: string) => {
    const email = `${name}.${tag}@tenancy.test`;
    return { ...(await connectNewUser(email)), email };
  };
  const aManager = await manager("a-manager");
  const bManager = await manager("b-manager");
  await withOwnerDb(async (db) => {
    await seedCompany(db, aManager.orgId, "karachi");
    await seedCompany(db, bManager.orgId, "bolan");
  });
  return { aManager, bManager, aStaff: await addPerson(aManager.orgId, `a-staff.${tag}@tenancy.test`, "staff") };
}

// Any trace of B in a reply: its marker word or its company ID. What the caller
// sent is blanked out first, because an error that repeats the caller's own
// input ("no supplier named Bolan Growers") shows nothing new.
export function tracesOfB(value: unknown, bOrgId: string, sent: unknown = {}): string[] {
  let text = JSON.stringify(value ?? null);
  const inputs: string[] = [];
  const collect = (v: unknown): void => {
    if (typeof v === "string" && v.length > 0) inputs.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === "object") Object.values(v).forEach(collect);
  };
  collect(sent);
  for (const input of inputs.sort((x, y) => y.length - x.length)) text = text.split(input).join("<sent>").split(input.toUpperCase()).join("<sent>");
  return [B_MARKER, bOrgId].filter((m) => text.toLowerCase().includes(m.toLowerCase()));
}
