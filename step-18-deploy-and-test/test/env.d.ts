// Bindings that exist only in tests (set in vitest.config.ts).
import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      TEST_OWNER_DB_URL: string;
      TEST_DEDICATED_OWNER_DB_URL: string;
    }
  }
}
