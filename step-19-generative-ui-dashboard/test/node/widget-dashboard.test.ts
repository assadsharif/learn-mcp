// The dashboard widget's reader (widgets/shared/dashboard.ts), in Node.
import { describe, expect, it } from "vitest";
import { parseDashboard } from "../../widgets/shared/dashboard.ts";
import { changeText } from "../../widgets/shared/format.ts";

const period = { label: "Last quarter", from: "2026-07-01", to: "2026-09-30" };
const one = (panel: unknown) => parseDashboard({ period, panels: [panel] })?.panels[0];

describe("parseDashboard", () => {
  it("formats figures for display", () => {
    const panel = one({
      kind: "kpis",
      title: "Key figures",
      cards: [
        { title: "Revenue", value: 12500, format: "rupees", change: 0.12 },
        { title: "Target", value: 0.456, format: "percent", change: null, note: "Target Rs 1" },
      ],
    });
    expect(panel).toMatchObject({ kind: "kpis", cards: [{ value: "Rs 12,500", change: 0.12 }, { value: "46%", change: null, note: "Target Rs 1" }] });
  });

  it("keeps an estimate marked as an estimate", () => {
    const bars = [{ label: "Dec 2026", revenue: 10, detail: "", estimate: true }];
    expect(one({ kind: "chart", title: "F", layout: "time", of: "month", bars })).toMatchObject({ bars: [{ estimate: true }] });
  });

  it("keeps a name with HTML in it as plain text (React draws it as characters)", () => {
    const evil = "<script>alert(1)</script>";
    expect(one({ kind: "chart", title: "T", layout: "ranked", of: "product", bars: [{ label: evil, revenue: 5, detail: "" }] })).toMatchObject({ bars: [{ label: evil }] });
    expect(one({ kind: "table", title: "T", empty: "none", columns: [{ label: "Product", format: "text" }], rows: [[evil]] })).toMatchObject({ rows: [[evil]] });
  });

  it("turns one panel it can't read into an error, and keeps the others", () => {
    const good = { kind: "table", title: "Draft", empty: "none", columns: [{ label: "P", format: "text" }], rows: [] };
    const bad = { kind: "table", title: "Broken", empty: "none", columns: [{ label: "P", format: "rupees" }], rows: [["not a number"]] };
    expect(parseDashboard({ period, panels: [good, bad, { kind: "html", title: "x" }] })?.panels.map((p) => p.kind)).toEqual(["table", "error", "error"]);
  });

  it("refuses anything that isn't a dashboard", () => {
    for (const v of [null, {}, { period, panels: [] }, { panels: [{}] }]) expect(parseDashboard(v)).toBeNull();
  });
});

it("says a change in words, not only an arrow", () => {
  expect([changeText(0.124), changeText(-0.05), changeText(0.001)]).toEqual(["▲ 12% up", "▼ 5% down", "No change"]);
});
