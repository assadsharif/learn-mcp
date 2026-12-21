// Builds every widget in widgets/ into one self-contained HTML file:
//   widgets/orders-table/  ->  dist/widgets/orders-table.html
//
// Run with `npm run build:widgets`. The dev, test, typecheck and deploy
// scripts run it first, so the Worker never serves a stale or missing widget.
// A widget is any folder in widgets/ with an index.html (shared/ has none).
//
// After building, it checks each file is really self-contained (no script
// or stylesheet from another origin) and under the size budget, and stops
// with an error if not.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const widgetsDir = join(root, "widgets");
const outDir = join(root, "dist", "widgets");
const tmpDir = join(root, "dist", "widget-build");

// Keep in step with test/widgets.test.ts. React and the ext-apps runtime
// (which validates host messages with Zod) are most of each file: the
// first stub was 447 KB raw, about 126 KB gzipped on the wire. The host
// fetches a widget once and caches it; tool results stay small and separate.
const MAX_BYTES = 600 * 1024;
const EXTERNAL = /<(script|link)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i;

const names = readdirSync(widgetsDir).filter((n) => existsSync(join(widgetsDir, n, "index.html")));
if (names.length === 0) throw new Error("No widgets found: expected widgets/<name>/index.html.");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// Vite's own CLI (node, not npx), so this works the same on Windows and Linux.
const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");

for (const name of names) {
  execFileSync(process.execPath, [viteBin, "build", "--config", join(root, "vite.widgets.config.ts")], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, WIDGET: name },
  });
  const built = join(tmpDir, name, "index.html");
  const target = join(outDir, `${name}.html`);
  copyFileSync(built, target);

  const html = readFileSync(target, "utf8");
  const bytes = statSync(target).size;
  if (EXTERNAL.test(html)) throw new Error(`${name}.html loads a script or stylesheet from outside the file; the sandbox would block it.`);
  if (/<script\b[^>]*\bsrc=/i.test(html)) throw new Error(`${name}.html still has a <script src>; the build didn't inline it.`);
  if (bytes > MAX_BYTES) throw new Error(`${name}.html is ${Math.round(bytes / 1024)} KB, over the ${MAX_BYTES / 1024} KB budget.`);
  console.log(`widget ${name}: dist/widgets/${name}.html, ${Math.round(bytes / 1024)} KB, self-contained`);
}

rmSync(tmpDir, { recursive: true, force: true });
