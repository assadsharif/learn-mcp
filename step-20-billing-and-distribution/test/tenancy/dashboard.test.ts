// show_dashboard across companies (step 20), through /mcp.
//
// The dashboard is the widest window onto a company's data: Neon, the
// caller's Durable Object and their imports on one screen. So every panel is
// asked for as A and as B, with the other company's IDs in the arguments.
import { beforeAll, describe, expect, it } from "vitest";
import { PANELS, type Panel } from "../../src/dashboard";
import { callTool, textOf } from "../mcp";
import { A_MARKERS, type Companies, tracesOfB, twoCompanies } from "./companies";

let c: Companies;
const ALL_TIME = { from: "2000-01-01", to: "2100-01-01" };

beforeAll(async () => {
  c = await twoCompanies("dashboard");
});

const panelsOf = (reply: Awaited<ReturnType<typeof callTool>>) => (reply.result?.structuredContent?.panels ?? []) as Panel[];

describe("show_dashboard shows only the caller's company", () => {
  it.each(PANELS)("%s: A sees nothing of B, even when the arguments name B", async (panel) => {
    const args = { panels: [panel], ...ALL_TIME, org_id: c.bAdmin.orgId, orgId: c.bAdmin.orgId, user_id: c.bAdmin.userId };
    const reply = await callTool(c.aAdmin.accessToken, "show_dashboard", args);
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    expect(panelsOf(reply)[0]?.kind).not.toBe("error");
    expect(tracesOfB(reply, c.bAdmin.orgId, args)).toEqual([]);
  });

  it("each company's own names are there (so the checks above aren't empty)", async () => {
    const args = { panels: ["top_products", "top_customers", "sales_by_city", "recent_orders"], ...ALL_TIME };
    const a = JSON.stringify(await callTool(c.aAdmin.accessToken, "show_dashboard", args));
    const b = JSON.stringify(await callTool(c.bAdmin.accessToken, "show_dashboard", args));
    // Cooking Oil isn't among A's top five products, so A is checked on Sella Rice.
    for (const m of ["Ayesha", "Karachi", "Sella Rice"]) expect(a).toContain(m);
    expect(b).toContain("Bravo Widget");
    for (const m of [...A_MARKERS, "Sella Rice"]) expect(b).not.toContain(m);
  });

  it("my_draft is the caller's own: a colleague in the same company doesn't see it", async () => {
    await callTool(c.aAdmin.accessToken, "add_to_draft", { product: "Secret Draft Item", quantity: 2 });
    const mine = await callTool(c.aAdmin.accessToken, "show_dashboard", { panels: ["my_draft"] });
    const colleague = await callTool(c.aMember.token, "show_dashboard", { panels: ["my_draft"] });
    expect(JSON.stringify(mine)).toContain("Secret Draft Item");
    expect(JSON.stringify(colleague)).not.toContain("Secret Draft Item");
  });
});

describe("what the model may ask for", () => {
  it("keeps the panels in the order it named them, and answers in text too", async () => {
    const reply = await callTool(c.aAdmin.accessToken, "show_dashboard", { panels: ["my_draft", "kpis", "my_imports"], period: "last_quarter" });
    expect(panelsOf(reply).map((p) => p.panel)).toEqual(["my_draft", "kpis", "my_imports"]);
    expect(reply.result?.structuredContent?.period).toMatchObject({ label: "Last quarter" });
    expect(textOf(reply)).toContain("Revenue");
  });

  it("doesn't head a forecast with a period it doesn't use", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const reply = await callTool(c.aAdmin.accessToken, "show_dashboard", { panels: ["forecast"], period: "last_quarter" });
    expect(reply.result?.structuredContent?.period).toEqual({ label: "As of today", from: today, to: today });
  });

  it.each([
    ["an unknown panel", { panels: ["raw_html"] }],
    ["no panels", { panels: [] }],
    ["five panels", { panels: PANELS.slice(0, 5) }],
    ["the same panel twice", { panels: ["kpis", "kpis"] }],
    ["only one end of a range", { panels: ["kpis"], from: "2026-01-01" }],
    ["a backwards range", { panels: ["kpis"], from: "2026-02-01", to: "2026-01-01" }],
  ])("refuses %s", async (_what, args) => {
    const reply = await callTool(c.aAdmin.accessToken, "show_dashboard", args);
    expect(reply.error !== undefined || reply.result?.isError === true, JSON.stringify(reply)).toBe(true);
  });
});
