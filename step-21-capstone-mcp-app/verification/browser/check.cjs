// Level 3: opens the four built screens in a real Chromium, gives each one the
// result the STAGING server returned (staging-results.json), and compares the
// numbers a person would read with the numbers in that result.
//
// The page around the screen is a small stand-in for a chat app, not claude.ai.
// Needs Playwright, which is not a dependency of this step:
//   npx -p playwright node verification/browser/check.cjs   (after npm run build:widgets)
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

const results = JSON.parse(fs.readFileSync(path.join(__dirname, "staging-results.json"), "utf8"));
const built = path.join(__dirname, "..", "..", "dist", "widgets");
const n = (x) => x.toLocaleString("en-US");
const product = (p) => [p.name, n(p.onHand)];

// What must be readable on each screen, worked out from the server's result.
const expected = {
  "stock-table": (r) => r.products.flatMap((p) => [...product(p), p.sku, n(p.reorderPoint)]),
  "reorder-form": (r) => r.suppliers[0].items.flatMap((i) => [i.name, n(i.unitCost)]),
  "order-card": (r) => [r.order.orderNumber, r.order.supplier, n(r.order.total), n(r.order.items[0].quantity), r.order.dueOn],
  dashboard: (r) => [n(r.panels[0].figures.stockValue), n(r.panels[0].figures.onTheWayValue), "PO-0006", ...r.panels[3].products.map((p) => n(p.sold))],
};

// The stand-in chat app: it answers the screen's handshake and sends one result.
const host = (result, theme) => `<body style="margin:0"><iframe id="f" style="border:0;width:100%;height:1000px"></iframe><script>
const f = document.getElementById("f"); window.asked = [];
addEventListener("message", ({ data: m }) => {
  const send = (x) => f.contentWindow.postMessage({ jsonrpc: "2.0", ...x }, "*");
  if (m.method === "ui/initialize") send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, hostInfo: { name: "check", version: "1" }, hostCapabilities: { serverTools: {}, message: { text: {} } }, hostContext: { theme: "${theme}" } } });
  else if (m.method === "ui/notifications/initialized") {
    send({ method: "ui/notifications/tool-input", params: { arguments: {} } });
    send({ method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "" }], structuredContent: ${JSON.stringify(result).replace(/</g, "\\u003c")} } });
  } else if (m.id !== undefined) { asked.push(m.method); send({ id: m.id, result: {} }); }
});
f.src = "/screen";
</script>`;

(async () => {
  const browser = await chromium.launch();
  let failed = false;
  for (const [screen, wants] of Object.entries(expected)) {
    for (const [theme, width] of [["dark", 720], ["light", 360]]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 2 });
      const errors = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("http://host.test/**", (r) => r.fulfill({
        contentType: "text/html",
        body: r.request().url().endsWith("/screen") ? fs.readFileSync(path.join(built, `${screen}.html`), "utf8") : host(results[screen], theme),
      }));
      await page.goto("http://host.test/");
      const frame = page.frames()[1];
      await frame.waitForLoadState();
      await page.waitForTimeout(800);
      const seen = await frame.evaluate(() => document.body.innerText + " " + [...document.querySelectorAll("input,svg text")].map((e) => e.value ?? e.textContent).join(" "));
      const missing = wants(results[screen]).filter((w) => !seen.includes(w));
      const cutOff = await frame.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      if (missing.length || errors.length || cutOff) failed = true;
      console.log(`${screen} ${theme} ${width}px: ${wants(results[screen]).length} values, missing: ${missing.join(", ") || "none"}; console errors: ${errors.join(" | ") || "none"}; wider than the page: ${cutOff ? "YES" : "no"}`);
      if (width === 720) await page.screenshot({ path: path.join(__dirname, `${screen}.png`) });
      await page.close();
    }
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
