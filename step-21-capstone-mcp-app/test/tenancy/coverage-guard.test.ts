// A new tool that nobody tried to break is a hole in the isolation proof. This
// reads the attack file's source and fails, naming the tool, when the server
// lists one that tools.test.ts never attacks. (The source comes through Vite's
// "?raw" import: the Workers runtime has no file system.)
import { expect, it } from "vitest";
import { rpc } from "../mcp";
import { twoCompanies } from "./companies";
import attacks from "./tools.test.ts?raw";

it("every tool is attacked in tools.test.ts", async () => {
  const c = await twoCompanies("coverage");
  const names = ((await rpc(c.aManager.accessToken, "tools/list")).result?.tools ?? []).map((t) => t.name);
  expect(names.length).toBeGreaterThan(20);
  expect(names.filter((n) => !attacks.includes(`["${n}", `))).toEqual([]);
});
