// Runs before each test (worker project). Left alone, the local queue and
// Workflow would run in the background, in the middle of other tests. So by
// default both are spies that only record. The tests about them deliver the
// messages (test/imports.test.ts) and start real runs
// (test/purchase-orders.test.ts) themselves.
import { env } from "cloudflare:workers";
import { beforeEach, vi } from "vitest";

function quiet(): void {
  vi.restoreAllMocks();
  vi.spyOn(env.CSV_IMPORTS, "sendBatch").mockResolvedValue(undefined as never);
  vi.spyOn(env.PO_WORKFLOW, "get").mockRejectedValue(new Error("no such run"));
  vi.spyOn(env.PO_WORKFLOW, "create").mockResolvedValue({} as never);
}
quiet(); // for a file's own beforeAll, which runs before any beforeEach
beforeEach(quiet);
