// The two companies every test in test/tenancy/ uses (step 07, instruction 7).
//
//   A  shared tier. Its sales (the demo data: "Ayesha Traders", "Cooking
//      Oil 1L", Karachi...) live in the SHARED database, beside other
//      companies' rows, kept apart only by row-level security.
//        aAdmin   admin of A
//        aMember  a member of A (and of nothing else)
//   B  dedicated tier: its own database (binding HYPERDRIVE_TENANT_ENTERPRISE).
//      Every one of its names carries the word "Bravo", so any trace of B in
//      an answer to A is easy to spot.
//        bAdmin   admin of B
//      B also has DECOY rows in the shared database, under B's own id. B never
//      reads them (its router sends it to its own database), but they sit
//      right beside A's rows, so A's isolation is tested where it is hardest.
//
// Every test acts as A and tries to reach B. Each test file builds its own
// pair (D1 is fresh per file; the Postgres test databases are shared by the
// whole run, so every name carries the file's tag).
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { seedCompany } from "../../scripts/seed.ts";
import { inTenantTransaction } from "../../src/tenant";
import { MCP_URL, connectNewUser, registerTenant, signUp, tokenFor, type Connected } from "../oauth";
import { withDedicatedOwnerDb, withOwnerDb } from "../owner-db";

export const B_MARKER = "bravo";
// A's own demo names: what a correct answer to A shows.
export const A_MARKERS = ["Ayesha", "Cooking Oil", "Karachi"];

export type Member = { userId: string; email: string; cookie: string; token: string };
export type Companies = {
  aAdmin: Connected & { email: string };
  aMember: Member;
  bAdmin: Connected & { email: string };
  // B's names, for the attacks to use.
  b: { orderNumbers: string[]; customerEmail: string; product: string };
};

// B's rows (customer, category, product, two orders with lines, one sheet
// row, company settings, company playbook), written AS company B.
async function seedBravo(db: Client, orgId: string, tag: string): Promise<void> {
  await inTenantTransaction(db, orgId, async () => {
    const email = `bravo.${tag}@bravo.test`;
    await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Bravo Traders', $2, 'Bravoabad')", [orgId, email]);
    await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Bravo Category')", [orgId]);
    await db.query(
      `INSERT INTO products (org_id, category_id, name, list_price)
       SELECT $1, category_id, 'Bravo Widget', 99 FROM categories WHERE org_id = $1`,
      [orgId],
    );
    await db.query(
      `INSERT INTO orders (org_id, order_number, order_date, customer_id)
       SELECT $1, n, DATE '2025-06-01', customer_id FROM customers, unnest(ARRAY['BRAVO-1', 'BRAVO-2']) AS n
       WHERE org_id = $1`,
      [orgId],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, 3, 99 FROM orders o JOIN products p USING (org_id) WHERE o.org_id = $1`,
      [orgId],
    );
    await db.query(
      `INSERT INTO staging.flat_sales (org_id, order_number, order_date, customer_name, customer_email, customer_city,
         product_name, category, unit_price, quantity)
       VALUES ($1, 'BRAVO-1', '2025-06-01', 'Bravo Traders', $2, 'Bravoabad', 'Bravo Widget', 'Bravo Category', '99.00', '3')`,
      [orgId, email],
    );
    await db.query(
      `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
       VALUES ($1, 'EUR', 4, 4242, 'bravo-admin')`,
      [orgId],
    );
    // Step 10: a company playbook, so the playbook skill and tool have
    // something of B's to leak.
    await db.query(
      `INSERT INTO company_playbook (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
       VALUES ($1, ARRAY['Bravo target 9,999,999'], ARRAY['Bravo Widget ships by the Bravo pallet'], ARRAY['Bravo manager signs off'], 'bravo-admin')`,
      [orgId],
    );
  });
}

async function addMember(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  await env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

export async function setRole(orgId: string, userId: string, role: "admin" | "member"): Promise<void> {
  await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?`).bind(role, orgId, userId).run();
}

export async function twoCompanies(tag: string): Promise<Companies> {
  const aEmail = `a-admin.${tag}@tenancy.test`;
  const aAdmin = { ...(await connectNewUser(aEmail)), email: aEmail };
  const bEmail = `b-admin.${tag}@tenancy.test`;
  const bAdmin = { ...(await connectNewUser(bEmail, MCP_URL, { registerCompany: false })), email: bEmail };
  await registerTenant(bAdmin.orgId, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE");

  await withOwnerDb(async (db) => {
    await seedCompany(db, aAdmin.orgId);
    await seedBravo(db, bAdmin.orgId, `${tag}-decoy`); // decoys beside A
  });
  await withDedicatedOwnerDb((db) => seedBravo(db, bAdmin.orgId, tag)); // B's real data

  // A's member: signs up (getting a personal company of their own), then
  // joins A. Their token speaks for A, as one from the company picker would.
  const mEmail = `a-member.${tag}@tenancy.test`;
  const m = await signUp(mEmail);
  await addMember(aAdmin.orgId, m.userId, "member");
  const aMember = { userId: m.userId, email: mEmail, cookie: m.cookie, token: await tokenFor(m.userId, aAdmin.orgId) };

  return {
    aAdmin,
    aMember,
    bAdmin,
    b: { orderNumbers: ["BRAVO-1", "BRAVO-2"], customerEmail: `bravo.${tag}@bravo.test`, product: "Bravo Widget" },
  };
}

// Any trace of B in a reply: its marker word or its company id. What the
// caller sent is blanked out first, because an error that repeats the
// caller's own input ("no customer bravo.x@bravo.test here") shows nothing
// the caller didn't already have.
export function tracesOfB(value: unknown, bOrgId: string, sent: unknown = {}): string[] {
  let text = JSON.stringify(value ?? null);
  const inputs: string[] = [];
  const collect = (v: unknown): void => {
    if (typeof v === "string" && v.length > 0) inputs.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === "object") Object.values(v).forEach(collect);
  };
  collect(sent);
  for (const input of inputs.sort((x, y) => y.length - x.length)) text = text.split(input).join("<sent>");
  return [B_MARKER, bOrgId].filter((m) => text.toLowerCase().includes(m.toLowerCase()));
}
