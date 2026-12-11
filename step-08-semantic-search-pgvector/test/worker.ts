// The Worker under test, as the tests call it: worker.fetch(request).
import { exports } from "cloudflare:workers";

// `cf workers types` builds the types from cloudflare.config.ts, where the
// entrypoint is a path ("src/index.ts"), so it can't see that src/index.ts
// exports a default fetch handler and types exports.default as possibly
// undefined. (Importing src/index.ts into the config to fix that makes the
// types circular: the code's Env comes from the config.) It is there, so we
// say so once, here, and fail loudly if it ever isn't.
const handler = exports.default;
if (!handler) throw new Error("src/index.ts has no default export");
export const worker = handler;
