// Runs before each test (worker project), step 15: create_order and
// submit_draft now put a "publish" message on the events queue after every
// order. Left alone, Miniflare's local queue would run the consumer in the
// background, in the middle of other tests. So by default the send is a spy
// that only records; test/tenancy/events.test.ts delivers the messages to
// the consumer by hand, as test/tenancy/imports-consumer.test.ts does.
import { env } from "cloudflare:workers";
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  vi.spyOn(env.EVENTS, "send").mockResolvedValue(undefined as never);
});
