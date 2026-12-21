// Step 17: custom spans for Workers traces.
//
// The runtime's own API (import { tracing } from "cloudflare:workers"; see
// https://developers.cloudflare.com/workers/observability/traces/custom-spans/).
// enterSpan ends the span by itself when the callback's promise settles, and
// records nothing when traces are off, so this is safe everywhere.
//
// The rule for attributes is the log rule (src/log.ts): IDs, names of things
// in the code, counts and codes. Never arguments, rows, names or emails.
import { tracing } from "cloudflare:workers";

type Attrs = Record<string, string | number | boolean | undefined>;

export function span<T>(name: string, attrs: Attrs, fn: () => Promise<T>): Promise<T> {
  // A runtime without tracing (an older local workerd) just runs the work.
  if (typeof tracing?.enterSpan !== "function") return fn();
  return tracing.enterSpan(name, async (s) => {
    s.setAttributes(attrs);
    return fn();
  });
}
