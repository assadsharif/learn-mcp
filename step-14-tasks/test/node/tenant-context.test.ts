// Unit tests for the tenant module's helpers (step 07, instruction 3). They
// run in Node because later steps' background handlers (queues, Workflows)
// use the same helpers outside a request.
import { describe, expect, it } from "vitest";
import {
  type TenantContext,
  TenantEnvelopeSchema,
  envelopeOf,
  tenantKey,
  tenantObjectName,
  tenantOf,
} from "../../src/tenant-context.ts";

const A: TenantContext = {
  orgId: "orgAlpha123",
  userId: "userAlice1",
  role: "admin",
  tier: "shared",
  requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
};
const B: TenantContext = { ...A, orgId: "orgBravo456", userId: "userBob2", role: "member" };

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(A, "settings")).toBe("org:orgAlpha123:settings");
    expect(tenantKey(A, "cache", "summary", "month")).toBe("org:orgAlpha123:cache:summary:month");
  });

  it("gives two companies different keys for the same parts", () => {
    expect(tenantKey(A, "settings")).not.toBe(tenantKey(B, "settings"));
  });

  it("refuses a key with no part after the company", () => {
    expect(() => tenantKey(A)).toThrow(/at least one part/);
  });

  it.each(["", "a:b", "org:orgBravo456:settings", "has space"])("refuses the part %j", (part) => {
    expect(() => tenantKey(A, part)).toThrow(/no ':' or spaces/);
  });

  it("can't be made to build another company's key from its parts", () => {
    // Without the ':' rule, tenantKey(A, "x:org:orgBravo456") could collide
    // with names under B. With it, any key A builds stays under org:orgAlpha123:.
    expect(() => tenantKey(A, "x:org:orgBravo456")).toThrow();
    expect(tenantKey(A, "settings").startsWith("org:orgAlpha123:")).toBe(true);
  });

  it("refuses a company ID that contains ':'", () => {
    expect(() => tenantKey({ orgId: "orgAlpha123:settings" }, "x")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names a person's object inside their company", () => {
    expect(tenantObjectName(A)).toBe("org:orgAlpha123:user:userAlice1");
  });

  it("gives the same user ID in two companies two different objects", () => {
    expect(tenantObjectName({ orgId: "orgAlpha123", userId: "same" })).not.toBe(
      tenantObjectName({ orgId: "orgBravo456", userId: "same" }),
    );
  });

  it("refuses IDs that contain ':'", () => {
    expect(() => tenantObjectName({ orgId: "orgAlpha123", userId: "u:1" })).toThrow();
  });
});

describe("envelopeOf / TenantEnvelope", () => {
  it("carries exactly the company, the user and the request ID", () => {
    const envelope = envelopeOf(A);
    expect(envelope).toEqual({ orgId: A.orgId, userId: A.userId, requestId: A.requestId });
    // Never the role or tier: those are looked up again when the work runs.
    expect(Object.keys(envelope).sort()).toEqual(["orgId", "requestId", "userId"]);
  });

  it("refuses a message that is missing a field or has a bad request ID", () => {
    expect(TenantEnvelopeSchema.safeParse({ orgId: A.orgId, userId: A.userId }).success).toBe(false);
    expect(TenantEnvelopeSchema.safeParse({ ...envelopeOf(A), requestId: "not-a-uuid" }).success).toBe(false);
  });
});

describe("tenantOf", () => {
  const ctxWith = (tenant: unknown) => ({ http: { authInfo: { token: "t", clientId: "c", scopes: [], extra: { tenant } } } });

  it("returns the tenant protectMcp put on the request", () => {
    expect(tenantOf(ctxWith(A))).toEqual(A);
  });

  it("throws when there is no verified tenant, instead of guessing one", () => {
    expect(() => tenantOf({})).toThrow(/No verified tenant/);
    expect(() => tenantOf(ctxWith({ ...A, role: "owner" }))).toThrow(/No verified tenant/);
    expect(() => tenantOf(ctxWith({ ...A, tier: undefined }))).toThrow(/No verified tenant/);
  });
});
