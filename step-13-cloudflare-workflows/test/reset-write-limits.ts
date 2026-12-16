// Runs before each test (worker project): empties every UserState's write
// counter, so a test that makes many write calls in a row isn't refused by
// the 20-per-minute limit left over from the test before it. Each test still
// meets the real limit within itself (test/rate-limit.test.ts relies on that).
//
// This reaches into the objects from the TEST side only (cloudflare:test,
// through the test-only USER_STATE_FOR_TESTS binding in vitest.config.ts).
// The server has no switch to turn the limit off: a test-only escape in the
// Worker would also be an escape in production.
import { listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";
import type { UserState } from "../src/user-state";

beforeEach(async () => {
  const ns = (env as unknown as { USER_STATE_FOR_TESTS: DurableObjectNamespace<UserState> }).USER_STATE_FOR_TESTS;
  for (const id of await listDurableObjectIds(ns)) {
    await runInDurableObject(ns.get(id), (_instance: UserState, state) => {
      state.storage.sql.exec("DELETE FROM write_calls");
    });
  }
});
