// The draft clean-up alarm (step 11, instruction 6). Nobody waits 24 hours
// in a test: we move the draft's "last changed" time into the past inside the
// object (runInDurableObject), then fire its alarm now (runDurableObjectAlarm).
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { DRAFT_TTL_MS, type UserState, userStateFor } from "../src/user-state";

const HOUR = 60 * 60 * 1000;
const somebody = () => ({ orgId: `org_alarm_${crypto.randomUUID().slice(0, 8)}`, userId: `u_alarm_${crypto.randomUUID().slice(0, 8)}` });

type Stub = ReturnType<typeof userStateFor>;
const inside = <R>(stub: Stub, fn: (state: DurableObjectState) => R | Promise<R>) =>
  runInDurableObject(stub, (_instance: UserState, state) => fn(state));
const alarmAt = (stub: Stub) => inside(stub, (s) => s.storage.getAlarm());
// "The draft was last changed this long ago."
const ageDraft = (stub: Stub, ms: number) => inside(stub, (s) => void s.storage.sql.exec("UPDATE draft_meta SET updated_at = ?", Date.now() - ms));

describe("the draft clean-up alarm", () => {
  it("every change moves the alarm to 24 hours after that change; clearing removes it", async () => {
    const stub = userStateFor(somebody());
    expect(await alarmAt(stub)).toBeNull();

    const before = Date.now();
    await stub.addLine({ product: "Cooking Oil 1L", quantity: 1 });
    const first = (await alarmAt(stub))!;
    expect(first).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    expect(first).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS);

    await scheduler.wait(5);
    await stub.addLine({ product: "Cooking Oil 1L", quantity: 1 });
    expect(await alarmAt(stub)).toBeGreaterThan(first);

    await stub.clearDraft();
    expect(await alarmAt(stub)).toBeNull();
  });

  it("clears a draft left untouched for 24 hours, and running the alarm again is harmless", async () => {
    const stub = userStateFor(somebody());
    await stub.addLine({ product: "Basmati Rice 5kg", quantity: 2 }, "buy@ayeshatraders.example");
    await ageDraft(stub, DRAFT_TTL_MS + HOUR);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.viewDraft()).toEqual({ lines: [], customer_email: null, updated_at: null, submitting_order_number: null });
    expect(await alarmAt(stub)).toBeNull();

    // A retried alarm (Cloudflare delivers at least once) finds nothing to do.
    await inside(stub, (s) => s.storage.setAlarm(Date.now() + HOUR));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.viewDraft()).lines).toEqual([]);
    expect(await alarmAt(stub)).toBeNull();
  });

  it("keeps a draft touched less than 24 hours ago, and waits the time that's left", async () => {
    const stub = userStateFor(somebody());
    await stub.addLine({ product: "Cooking Oil 1L", quantity: 3 });
    await ageDraft(stub, 23 * HOUR);
    // An alarm set earlier; runDurableObjectAlarm runs it now. (One set for
    // "now" would fire by itself before the test could run it.)
    await inside(stub, (s) => s.storage.setAlarm(Date.now() + HOUR));

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.viewDraft()).lines).toEqual([{ product: "Cooking Oil 1L", quantity: 3 }]);
    // Re-armed for about one hour from now (24 h after the last change).
    const next = (await alarmAt(stub))!;
    expect(next - Date.now()).toBeGreaterThan(HOUR - 60_000);
    expect(next - Date.now()).toBeLessThanOrEqual(HOUR);
  });

  it("clears a draft left mid-submit for 24 hours (a saved order in Neon is never touched)", async () => {
    const stub = userStateFor(somebody());
    await stub.addLine({ product: "Cooking Oil 1L", quantity: 1 }, "buy@ayeshatraders.example");
    expect((await stub.beginSubmit("ALARM-1")).ok).toBe(true);
    await ageDraft(stub, DRAFT_TTL_MS + HOUR);

    await runDurableObjectAlarm(stub);
    const draft = await stub.viewDraft();
    expect(draft.lines).toEqual([]);
    expect(draft.submitting_order_number).toBeNull();
  });

  it("drops rate-limit rows older than a minute while it's awake", async () => {
    const stub = userStateFor(somebody());
    await stub.takeWriteSlot(Date.now() - 5 * 60_000);
    await stub.takeWriteSlot(Date.now());
    await inside(stub, (s) => s.storage.setAlarm(Date.now() + HOUR));
    await runDurableObjectAlarm(stub);
    const rows = await inside(stub, (s) => s.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM write_calls").one().n);
    expect(rows).toBe(1);
  });

  it("an alarm on an object with no draft does nothing and sets no new alarm", async () => {
    const stub = userStateFor(somebody());
    // No alarm set: nothing runs.
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    // An alarm with nothing to clean.
    await inside(stub, (s) => s.storage.setAlarm(Date.now() + HOUR));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.viewDraft()).lines).toEqual([]);
    expect(await alarmAt(stub)).toBeNull();
  });
});
