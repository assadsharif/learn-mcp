// The tenant router: which database a company's queries reach. Every company is
// on the shared tier today, so what matters is that anything else is REFUSED,
// never quietly sent to the shared database.
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { seedCompany } from "../scripts/seed.ts";
import { forEnvelope } from "../src/db";
import { listTools } from "./mcp";
import { MCP_URL, connectNewUser, registerTenant } from "./oauth";
import { withOwnerDb } from "./owner-db";

const envelope = (u: { orgId: string; userId: string }) => ({ orgId: u.orgId, userId: u.userId, requestId: crypto.randomUUID() });

describe("the router fails closed", () => {
  it("refuses a company nobody registered, instead of assuming the shared tier", async () => {
    const eve = await connectNewUser("eve.router@example.test", MCP_URL, { registerCompany: false });
    const res = await listTools(eve.accessToken);
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("isn't set up on Stockroom");
    await expect(forEnvelope(envelope(eve), async () => 1)).rejects.toThrow(/can't be routed/);
  });

  it("refuses a dedicated company whose database isn't connected, though the shared one holds rows of theirs", async () => {
    const finn = await connectNewUser("finn.router@example.test");
    await withOwnerDb((db) => seedCompany(db, finn.orgId, "bolan"));
    // A name of the right shape, but there is no such binding.
    await registerTenant(finn.orgId, "dedicated", "HYPERDRIVE_TENANT_GHOST");
    const res = await listTools(finn.accessToken);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("isn't connected");
    await expect(forEnvelope(envelope(finn), async () => 1)).rejects.toThrow(/can't be routed/);
  });

  it("follows a change of tier on the very next call", async () => {
    const gina = await connectNewUser("gina.router@example.test");
    expect((await listTools(gina.accessToken)).status).toBe(200);
    await registerTenant(gina.orgId, "dedicated", "HYPERDRIVE_TENANT_GHOST");
    expect((await listTools(gina.accessToken)).status).toBe(503);
    await registerTenant(gina.orgId, "shared");
    expect((await listTools(gina.accessToken)).status).toBe(200);
  });
});

it("background work opens one database connection, not two (a Workflow run has a limit)", async () => {
  const hana = await connectNewUser("hana.router@example.test");
  const connect = vi.spyOn(Client.prototype, "connect");
  await forEnvelope(envelope(hana), async () => 1);
  expect(connect).toHaveBeenCalledTimes(1);
});
