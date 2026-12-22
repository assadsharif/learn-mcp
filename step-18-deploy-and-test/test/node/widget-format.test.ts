// The widgets' shared formatting helpers (widgets/shared/format.ts), in Node.
import { describe, expect, it } from "vitest";
import { formatCount, formatRupees, plural } from "../../widgets/shared/format.ts";

describe("widget formatting", () => {
  it("writes rupees the way the server's text answers do", () => {
    expect(formatRupees(12500)).toBe("Rs 12,500");
    expect(formatRupees(99.5)).toBe("Rs 99.5");
    expect(formatRupees(0)).toBe("Rs 0");
  });

  it("groups thousands in counts", () => {
    expect(formatCount(1250)).toBe("1,250");
  });

  it("picks singular or plural", () => {
    expect(plural(1, "order")).toBe("1 order");
    expect(plural(3, "order")).toBe("3 orders");
    expect(plural(2, "category", "categories")).toBe("2 categories");
  });
});
