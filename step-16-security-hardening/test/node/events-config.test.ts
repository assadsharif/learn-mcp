// Step 15: the events queues and the company Durable Object are named the
// same in the code and in cloudflare.config.ts. A wrong name would leave
// events unhandled, with no other error.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = readFileSync("cloudflare.config.ts", "utf8");
const code = readFileSync("src/events-extension.ts", "utf8");
const constant = (name: string) => code.match(new RegExp(`${name} = "([^"]+)"`))?.[1];

describe("the events configuration", () => {
  it("binds the events queue as a producer and consumes it and its dead-letter queue", () => {
    const queue = constant("EVENTS_QUEUE");
    const dlq = constant("EVENTS_DEAD_LETTER_QUEUE");
    expect(queue).toBe("learn-mcp-step-16-events");
    expect(dlq).toBe("learn-mcp-step-16-events-dlq");
    expect(config).toContain(`EVENTS: bindings.queue({ name: "${queue}" })`);
    const consumed = [...config.matchAll(/triggers\.queue\(\{\s*name: "([^"]+)"/g)].map((m) => m[1]);
    expect(consumed).toEqual(expect.arrayContaining([queue, dlq]));
    expect(config).toContain(`deadLetterQueue: "${dlq}"`);
  });

  it("exports the CompanyEvents Durable Object and runs the outbox sweep on a schedule", () => {
    expect(config).toContain(`CompanyEvents: exports.durableObject({ storage: "sqlite" })`);
    expect(config).toMatch(/triggers\.scheduled\(\{ schedule: "\*\/5 \* \* \* \*" \}\)/);
  });

  it("has no nodejs_compat flag and the step's own date", () => {
    expect(config).not.toMatch(/compatibilityFlags|nodejs_compat"/);
    expect(config).toContain(`compatibilityDate: "2026-12-20"`);
  });
});
