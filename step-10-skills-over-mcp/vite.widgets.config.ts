import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// The widget build, separate from the Worker build (vite.config.ts).
//
// Each widget in widgets/<name>/ becomes ONE self-contained HTML file: React,
// the ext-apps runtime, our code and the CSS are all inlined into it. The
// host renders it in a sandboxed iframe that blocks scripts and styles from
// other origins, so a widget that loaded React from a CDN would stay blank.
//
// vite-plugin-singlefile handles one entry per build, so
// scripts/build-widgets.ts runs this config once per widget, naming it in
// the WIDGET environment variable.
const widget = process.env.WIDGET;
if (!widget || !/^[a-z0-9-]+$/.test(widget)) {
  throw new Error("Set WIDGET to a widget folder name, e.g. WIDGET=orders-table (scripts/build-widgets.ts does this).");
}

export default defineConfig({
  root: resolve(import.meta.dirname, "widgets", widget),
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: resolve(import.meta.dirname, "dist", "widget-build", widget),
    emptyOutDir: true,
    // Widgets run in current Claude and ChatGPT apps; no old-browser output.
    target: "es2022",
  },
  // Quiet build output; scripts/build-widgets.ts prints one line per widget.
  logLevel: "warn",
});
