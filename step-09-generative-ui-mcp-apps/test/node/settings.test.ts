// Company settings in Postgres (migration 007, src/settings.ts), run as the
// connector role stockroom_app, exactly as update_company_settings runs it.
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, readSettings, writeSettings } from "../../src/settings.ts";
import { inTenantTransaction } from "../../src/tenant.ts";
import { appUrl } from "../test-db.ts";
import { connect, freshMigratedDb } from "./fresh-db.ts";

const NAME = `step09_settings_${process.pid}_test`;
const ALPHA = "org_settings_alpha01";
const BRAVO = "org_settings_bravo01";

let app: Client;

beforeAll(async () => {
  await freshMigratedDb(NAME);
  app = await connect(appUrl(NAME));
});

afterAll(async () => {
  await app?.end();
});

const asAlpha = <T>(fn: (db: Client) => Promise<T>) => inTenantTransaction(app, ALPHA, fn);

describe("company settings", () => {
  it("are the defaults until an admin saves something", async () => {
    expect(await asAlpha((db) => readSettings(db, ALPHA))).toEqual(DEFAULT_SETTINGS);
  });

  it("first save fills the fields not given from the defaults, and records who and when", async () => {
    const saved = await asAlpha((db) => writeSettings(db, ALPHA, "user-1", { currency: "PKR" }));
    expect(saved).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 1, salesThreshold: 1000 });
    expect(saved.updatedAt).not.toBeNull();
    const row = await asAlpha(async (db) => (await db.query("SELECT updated_by FROM company_settings WHERE org_id = $1", [ALPHA])).rows[0]);
    expect(row).toEqual({ updated_by: "user-1" });
  });

  it("a later save changes only the fields it names", async () => {
    await asAlpha((db) => writeSettings(db, ALPHA, "user-2", { fiscalYearStartMonth: 7 }));
    const saved = await asAlpha((db) => writeSettings(db, ALPHA, "user-2", { salesThreshold: 1234.56 }));
    expect(saved).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 1234.56 });
  });

  it("the table's checks refuse values the tool's schema would also refuse", async () => {
    for (const change of [{ currency: "pkr" }, { fiscalYearStartMonth: 13 }, { salesThreshold: -1 }]) {
      await expect(asAlpha((db) => writeSettings(db, ALPHA, "user-3", change)), JSON.stringify(change)).rejects.toThrow(/check constraint/);
    }
  });

  it("can't be written for another company, even by asking for it", async () => {
    await expect(asAlpha((db) => writeSettings(db, BRAVO, "user-1", { currency: "EUR" }))).rejects.toThrow(
      /new row violates row-level security policy/,
    );
  });

  it("can't be deleted by the connector role", async () => {
    await expect(asAlpha((db) => db.query("DELETE FROM company_settings WHERE org_id = $1", [ALPHA]))).rejects.toThrow(/permission denied/);
  });
});
