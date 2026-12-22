// UserState isolation (step 11, instruction 3): the same user ID in two
// companies must reach two different Durable Objects, so one company's draft
// can never be read or changed from the other.
import { describe, expect, it } from "vitest";
import { tenantObjectName } from "../../src/tenant-context";
import { userStateFor } from "../../src/user-state";

// A fresh user ID per test run, so these objects never share storage with
// another test file's (a shared object would also share its rate limit later).
const sameUserId = `u_${crypto.randomUUID().replaceAll("-", "")}`;
const inA = { orgId: "org_state_a", userId: sameUserId };
const inB = { orgId: "org_state_b", userId: sameUserId };

describe("UserState: one object per person per company", () => {
  it("names the object from the company AND the user", () => {
    expect(tenantObjectName(inA)).toBe(`org:org_state_a:user:${sameUserId}`);
    expect(tenantObjectName(inA)).not.toBe(tenantObjectName(inB));
  });

  it("never lets the same user ID in two companies share a draft", async () => {
    const a = userStateFor(inA);
    const b = userStateFor(inB);
    expect(a.id.equals(b.id)).toBe(false);

    await a.addLine({ product: "Basmati Rice 5kg", quantity: 3 });

    // B sees nothing of A's draft...
    expect((await b.viewDraft()).lines).toEqual([]);
    await b.addLine({ product: "Cooking Oil 1L", quantity: 1 });

    // ...and A's draft is untouched by B's change.
    expect((await a.viewDraft()).lines).toEqual([{ product: "Basmati Rice 5kg", quantity: 3 }]);
    expect((await b.viewDraft()).lines).toEqual([{ product: "Cooking Oil 1L", quantity: 1 }]);
  });

  it("reaches the same object again for the same person (the state survives between calls)", async () => {
    const again = userStateFor(inA);
    expect(again.id.equals(userStateFor(inA).id)).toBe(true);
    expect((await again.viewDraft()).lines).toEqual([{ product: "Basmati Rice 5kg", quantity: 3 }]);
  });

  it("refuses a company or user ID that could forge another name", () => {
    // A ':' would let "org:a:user:x" be built from different parts.
    expect(() => userStateFor({ orgId: "org_a:user", userId: "x" })).toThrow();
    expect(() => userStateFor({ orgId: "org_a", userId: "x:y" })).toThrow();
  });
});
