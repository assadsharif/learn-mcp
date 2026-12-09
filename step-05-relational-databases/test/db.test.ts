import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

// Runs inside the Workers runtime, so this proves the real Worker code can
// reach Postgres (here, the Docker test database) through pg.
describe("withDb", () => {
  it("connects, runs a query and returns its result", async () => {
    const row = await withDb(async (db) => (await db.query<{ answer: number }>("SELECT 1 + 1 AS answer")).rows[0]);
    expect(row?.answer).toBe(2);
  });

  it("talks to the PostgreSQL 18 test database, never Neon", async () => {
    const info = await withDb(
      async (db) =>
        (await db.query<{ db: string; v: string }>("SELECT current_database() AS db, current_setting('server_version_num') AS v")).rows[0],
    );
    expect(info?.db).toBe("step05_test");
    expect(Number(info?.v)).toBeGreaterThanOrEqual(180000);
  });

  it("still closes the connection when the work inside fails", async () => {
    await expect(withDb((db) => db.query("SELECT * FROM no_such_table"))).rejects.toThrow(/no_such_table/);
    // A fresh call still works, so the failed one didn't leave anything broken.
    const row = await withDb(async (db) => (await db.query<{ ok: number }>("SELECT 1 AS ok")).rows[0]);
    expect(row?.ok).toBe(1);
  });
});
