// A company's settings (migration 007): currency, the month its fiscal year
// starts, and a sales threshold. Neon is the source of truth; Workers KV
// keeps a short-lived copy (see src/company.ts).
//
// Like src/sales.ts, these functions take an already-open transaction with
// the company set (forTenant in src/db.ts), and still filter on org_id
// themselves: row-level security is the safety net, not the only filter.
// No Workers-only imports, so the Node tests can run the very same SQL.
import type { Client } from "pg";
import { z } from "zod";

export const SettingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().min(0).max(999_999_999_999.99),
  // When an admin last saved, or null while the company still uses the defaults.
  updatedAt: z.iso.datetime().nullable(),
});
export type Settings = z.infer<typeof SettingsSchema>;

// What a company uses until an admin saves something. Kept in code, not in a
// row per company, so a new company needs no setup.
export const DEFAULT_SETTINGS: Settings = { currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 1000, updatedAt: null };

// What update_company_settings may change. Every field is optional; a field
// left out keeps its current value.
export type SettingsChange = Partial<Pick<Settings, "currency" | "fiscalYearStartMonth" | "salesThreshold">>;

type Row = { currency: string; fiscal_year_start_month: number; sales_threshold: string; updated_at: Date };

// numeric comes back from pg as a string (it can be bigger than a JS number);
// ours fits, so convert, then check the whole shape.
function fromRow(row: Row): Settings {
  return SettingsSchema.parse({
    currency: row.currency,
    fiscalYearStartMonth: Number(row.fiscal_year_start_month),
    salesThreshold: Number(row.sales_threshold),
    updatedAt: row.updated_at.toISOString(),
  });
}

export async function readSettings(db: Client, orgId: string): Promise<Settings> {
  const { rows } = await db.query<Row>(
    `SELECT currency, fiscal_year_start_month, sales_threshold, updated_at
       FROM company_settings WHERE org_id = $1`,
    [orgId],
  );
  return rows[0] ? fromRow(rows[0]) : DEFAULT_SETTINGS;
}

// One statement, so two admins saving at once can't lose each other's
// fields: the first save creates the row (defaults for anything not given),
// and every later one changes only the fields it names (COALESCE keeps the
// rest). The casts tell Postgres each parameter's type, since a NULL alone
// has none.
export async function writeSettings(db: Client, orgId: string, userId: string, change: SettingsChange): Promise<Settings> {
  const { rows } = await db.query<Row>(
    `INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, updated_at)
     VALUES ($1, COALESCE($2::text, $6::text), COALESCE($3::smallint, $7::smallint), COALESCE($4::numeric, $8::numeric), $5, now())
     ON CONFLICT (org_id) DO UPDATE SET
       currency = COALESCE($2::text, s.currency),
       fiscal_year_start_month = COALESCE($3::smallint, s.fiscal_year_start_month),
       sales_threshold = COALESCE($4::numeric, s.sales_threshold),
       updated_by = $5,
       updated_at = now()
     WHERE s.org_id = $1
     RETURNING currency, fiscal_year_start_month, sales_threshold, updated_at`,
    [
      orgId,
      change.currency ?? null,
      change.fiscalYearStartMonth ?? null,
      change.salesThreshold ?? null,
      userId,
      DEFAULT_SETTINGS.currency,
      DEFAULT_SETTINGS.fiscalYearStartMonth,
      DEFAULT_SETTINGS.salesThreshold,
    ],
  );
  if (!rows[0]) throw new Error("The settings row wasn't saved.");
  return fromRow(rows[0]);
}
