// A guard on the cross-tenant suite itself (step 17, instruction 3). The
// isolation proof is only as good as its coverage: a new tool that no
// tenancy test calls is a tool nobody has tried to break. So this file reads
// the other test files' SOURCE and fails, naming the tool, when the server
// lists a tool that tools.test.ts never mentions.
//
// The source arrives through Vite's "?raw" import (test/raw-imports.d.ts),
// because the Workers runtime the tests run in has no file system.
import { beforeAll, describe, expect, it } from "vitest";
import { rpc } from "../mcp";
import auditSource from "./audit.test.ts?raw";
import { twoCompanies } from "./companies";
import toolsSource from "./tools.test.ts?raw";

// Tools deliberately not covered by tools.test.ts, each with the reason.
// Empty today: every listed tool is attacked there. Add one only for a real,
// agreed gap, never to make this test pass.
const ALLOWED_GAPS: Record<string, string> = {};

type ListedTool = { name: string; annotations?: { readOnlyHint?: boolean } };
let tools: ListedTool[];

beforeAll(async () => {
  const c = await twoCompanies("coverage");
  const reply = await rpc(c.aAdmin.accessToken, "tools/list", {});
  tools = (reply.result?.tools ?? []) as ListedTool[];
});

// A whole-word match, so "view_draft" isn't found inside "preview_drafts".
const mentions = (source: string, name: string) => new RegExp(`\\b${name}\\b`).test(source);

describe("the tenancy suite covers every tool", () => {
  it("reads real files and a real tool list (so the checks below aren't empty)", () => {
    expect(toolsSource).toContain("ATTACKS");
    expect(auditSource).toContain("audit_events");
    expect(tools.length).toBeGreaterThan(0);
  });

  it("tools.test.ts mentions every tool the server lists", () => {
    const missing = tools.map((t) => t.name).filter((name) => !mentions(toolsSource, name) && !(name in ALLOWED_GAPS));
    expect(missing, "tools with no cross-tenant attack in tools.test.ts").toEqual([]);
  });

  it("every allowed gap is still a real tool", () => {
    // A stale entry would quietly excuse a future tool of the same name.
    expect(Object.keys(ALLOWED_GAPS).filter((name) => !tools.some((t) => t.name === name))).toEqual([]);
  });

  it("audit.test.ts calls at least one read tool and one write tool", () => {
    // The audit wrapper is applied to every tool in one place (src/index.ts),
    // so audit.test.ts needn't call all 30. But read and write tools are
    // registered down different paths (scopes, rate limit), so both kinds
    // must be shown to leave an audit row.
    const called = tools.filter((t) => mentions(auditSource, t.name));
    expect(called.some((t) => t.annotations?.readOnlyHint === true), "a read tool").toBe(true);
    expect(called.some((t) => t.annotations?.readOnlyHint !== true), "a write tool").toBe(true);
  });
});
