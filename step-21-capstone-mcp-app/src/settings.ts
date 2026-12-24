// A company's settings (migration 003): its currency, and how many days after a
// delivery is due (and between reminders) people are reminded of it. Neon is
// the source of truth; Workers KV keeps a short-lived copy (src/company.ts).
//
// These functions take an already-open transaction with the company set
// (forTenant in src/db.ts), and still filter on org_id themselves: row-level
// security is the safety net, not the only filter.
import type { Client } from "pg";
import { z } from "zod";

export const SettingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  reminderDays: z.number().int().min(1).max(30),
  // When a manager last saved, or null while the company still uses the defaults.
  updatedAt: z.iso.datetime().nullable(),
});
export type Settings = z.infer<typeof SettingsSchema>;

// What a company uses until a manager saves something. Kept in code, so a new
// company needs no setup.
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", reminderDays: 3, updatedAt: null };

// A field left out keeps its current value.
export type SettingsChange = Partial<Pick<Settings, "currency" | "reminderDays">>;

type Row = { currency: string; reminder_days: number; updated_at: Date };
const fromRow = (row: Row): Settings => SettingsSchema.parse({ currency: row.currency, reminderDays: Number(row.reminder_days), updatedAt: row.updated_at.toISOString() });

export async function readSettings(db: Client, orgId: string): Promise<Settings> {
  const { rows } = await db.query<Row>("SELECT currency, reminder_days, updated_at FROM company_settings WHERE org_id = $1", [orgId]);
  return rows[0] ? fromRow(rows[0]) : DEFAULT_SETTINGS;
}

// One statement, so two managers saving at once can't lose each other's fields:
// COALESCE keeps whatever this save doesn't name.
export async function writeSettings(db: Client, orgId: string, userId: string, change: SettingsChange): Promise<Settings> {
  const { rows } = await db.query<Row>(
    `INSERT INTO company_settings AS s (org_id, currency, reminder_days, updated_by, updated_at)
     VALUES ($1, COALESCE($2::text, $5::text), COALESCE($3::smallint, $6::smallint), $4, now())
     ON CONFLICT (org_id) DO UPDATE SET
       currency = COALESCE($2::text, s.currency),
       reminder_days = COALESCE($3::smallint, s.reminder_days),
       updated_by = $4,
       updated_at = now()
     WHERE s.org_id = $1
     RETURNING currency, reminder_days, updated_at`,
    [orgId, change.currency ?? null, change.reminderDays ?? null, userId, DEFAULT_SETTINGS.currency, DEFAULT_SETTINGS.reminderDays],
  );
  if (!rows[0]) throw new Error("The settings row wasn't saved.");
  return fromRow(rows[0]);
}
