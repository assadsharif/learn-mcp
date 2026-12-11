import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// `cf dev` and `cf deploy` build the Worker with Vite and Cloudflare's Vite
// plugin, which reads cloudflare.config.ts for the Worker's name, entrypoint
// and bindings. Vite owns only how the code is bundled.
export default defineConfig({
  plugins: [cloudflare()],
  resolve: {
    // One Zod for the whole bundle. Better Auth imports "zod/v4" and our code
    // (and the MCP SDK) imports "zod"; bundled as two separate modules, their
    // schema classes don't recognise each other and the Worker crashes at
    // startup with "ZodLazy is not a constructor". Both names point at the
    // same Zod 4 package, so we send them to one copy. The pattern matches
    // "zod/v4" exactly, so "zod/v4/core" and friends are left alone.
    // (vitest.config.ts repeats this alias for the tests.)
    alias: [{ find: /^zod\/v4$/, replacement: "zod" }],
  },
});
