// Turning CSV text into queue messages (src/imports.ts): the parser, the shape
// checks, and the packing that never splits an order.
import { describe, expect, it } from "vitest";
import {
  IMPORT_HEADER,
  IMPORT_HEADER_WITH_PRICE,
  ImportFormatError,
  ImportMessageSchema,
  MAX_CSV_BYTES,
  ROWS_PER_MESSAGE,
  type ImportRow,
  buildMessages,
  groupIntoOrders,
  packIntoBatches,
  parseCsv,
  parseImportCsv,
  sha256Hex,
} from "../../src/imports.ts";

const HEADER = IMPORT_HEADER.join(",");
const PRICE_HEADER = IMPORT_HEADER_WITH_PRICE.join(",");
const TENANT = { orgId: "org_imports_alpha", userId: "user_1", requestId: "6f1c2a7e-3b4d-4e5f-8a9b-0c1d2e3f4a5b" };
const IMPORT_ID = "0b0f6a52-1d8e-4c1e-9a53-5c1f0a2b3c4d";

// `lines` CSV rows of one order, each with its own product.
const order = (number: string, lines: number) =>
  Array.from({ length: lines }, (_, i) => `${number},2025-01-15,buy@shop.test,Product ${i + 1},2`);
const csvOf = (...rows: string[]) => [HEADER, ...rows].join("\n");

describe("parseCsv", () => {
  it("reads quoted fields: commas, doubled quotes and line breaks inside them", () => {
    expect(parseCsv('a,"b, c","say ""hi""","two\nlines"\nnext,1')).toEqual([
      { line: 1, fields: ["a", "b, c", 'say "hi"', "two\nlines"] },
      { line: 3, fields: ["next", "1"] }, // the quoted line break counted
    ]);
  });

  it("gives the same answer for CRLF, LF, and a last line with or without a break", () => {
    const expected = [
      { line: 1, fields: ["a", "b"] },
      { line: 2, fields: ["c", "d"] },
    ];
    for (const text of ["a,b\nc,d", "a,b\nc,d\n", "a,b\r\nc,d", "a,b\r\nc,d\r\n"]) expect(parseCsv(text), JSON.stringify(text)).toEqual(expected);
  });

  it("drops Excel's byte order mark", () => {
    expect(parseCsv(`${String.fromCharCode(0xfeff)}a,b`)).toEqual([{ line: 1, fields: ["a", "b"] }]);
  });

  it("skips blank lines but keeps counting them", () => {
    expect(parseCsv("a\n\n   \nb").map((r) => r.line)).toEqual([1, 4]);
  });

  it("keeps empty fields, including the last one", () => {
    expect(parseCsv("a,,")).toEqual([{ line: 1, fields: ["a", "", ""] }]);
  });

  it.each([
    ["a quote that never closes", 'a\n"b', /Line 2: a quoted field is never closed/],
    ["text after a closing quote", '"a"b', /Line 1: there is text after a closing double quote/],
  ])("refuses %s", (_name, text, message) => {
    expect(() => parseCsv(text)).toThrow(message);
  });
});

describe("parseImportCsv", () => {
  it("returns each row as trimmed text with its line number; the first data row is line 2", () => {
    expect(parseImportCsv(csvOf("SO-1, 2025-01-15 ,buy@shop.test,\"Oil, 1L\",not a number"))).toEqual([
      // "not a number" is kept: the consumer judges values, not this function.
      { row: 2, order_number: "SO-1", order_date: "2025-01-15", customer_email: "buy@shop.test", product: "Oil, 1L", quantity: "not a number" },
    ]);
  });

  it("accepts the header in any case, with spaces around the names", () => {
    expect(parseImportCsv(` Order_Number , ORDER_DATE,customer_email,Product,quantity\n${order("SO-1", 1)[0]}`)).toHaveLength(1);
  });

  it.each([
    ["a missing column", "order_number,order_date,customer_email,product"],
    ["columns in another order", "order_date,order_number,customer_email,product,quantity"],
    ["an extra column that isn't unit_price", `${HEADER},discount`],
    ["unit_price anywhere but last", "order_number,order_date,customer_email,product,unit_price,quantity"],
    ["a column after unit_price", `${PRICE_HEADER},notes`],
    ["no header at all", order("SO-1", 1)[0]!],
    ["only blank lines", "\n\n"],
  ])("refuses %s, and names both headers it accepts", (_name, firstLine) => {
    expect(() => parseImportCsv(`${firstLine}\n${order("SO-1", 1)[0]}`)).toThrow(`${HEADER} or ${PRICE_HEADER}`);
  });

  it("carries unit_price as typed, and leaves it out when the cell is empty or there is no such column", () => {
    const line = order("SO-1", 1)[0]!;
    const priced = parseImportCsv([PRICE_HEADER.toUpperCase(), `${line}, 560.50 `, `${line},`, `${line},   `, `${line},free`].join("\n"));
    // "free" is kept: the consumer judges values.
    expect(priced.map((r) => r.unit_price)).toEqual(["560.50", undefined, undefined, "free"]);
    // Empty and absent are the very same row to the consumer.
    expect(priced[1]).toEqual({ ...parseImportCsv(csvOf(line))[0], row: 3 });
    expect("unit_price" in priced[1]!).toBe(false);
  });

  it("holds every row to its own header's number of fields", () => {
    const line = order("SO-1", 1)[0]!;
    expect(() => parseImportCsv([PRICE_HEADER, `${line},560`, line].join("\n"))).toThrow(/Line 3 has 5 field\(s\), but the header has 6/);
    expect(() => parseImportCsv(csvOf(`${line},560`))).toThrow(/Line 2 has 6 field\(s\), but the header has 5/);
  });

  it("refuses a header with no rows", () => {
    expect(() => parseImportCsv(HEADER)).toThrow(/no rows/);
  });

  it("names the line with too few or too many fields", () => {
    expect(() => parseImportCsv(csvOf(order("SO-1", 1)[0]!, "SO-2,2025-01-15"))).toThrow(/Line 3 has 2 field\(s\), but the header has 5/);
    expect(() => parseImportCsv(csvOf("SO-1,2025-01-15,buy@shop.test,Oil, 1L,2"))).toThrow(/Line 2 has 6 field\(s\).*double quotes/);
  });

  it("names the line and column of a value that is too long", () => {
    expect(() => parseImportCsv(csvOf(`SO-1,2025-01-15,buy@shop.test,${"x".repeat(201)},2`))).toThrow(/Line 2: product is longer than 200/);
  });

  it("takes 1,000 rows and refuses 1,001", () => {
    const rows = Array.from({ length: 1001 }, (_, i) => `SO-${i},2025-01-15,buy@shop.test,Oil,1`);
    expect(parseImportCsv(csvOf(...rows.slice(0, 1000)))).toHaveLength(1000);
    expect(() => parseImportCsv(csvOf(...rows))).toThrow(/1,001 rows, and the limit is 1,000/);
  });

  it("measures bytes, not characters", () => {
    // Each of these letters is 2 bytes, so this is over the limit in bytes only.
    const text = csvOf("ا".repeat(MAX_CSV_BYTES / 2));
    expect(text.length).toBeLessThan(MAX_CSV_BYTES);
    expect(() => parseImportCsv(text)).toThrow(/too large/);
  });
});

describe("groupIntoOrders", () => {
  it("puts an order's lines together even when the file scatters them", () => {
    const rows = parseImportCsv(csvOf(order("SO-1", 1)[0]!, order("SO-2", 1)[0]!, "SO-1,2025-01-15,buy@shop.test,Rice,1"));
    expect(groupIntoOrders(rows).map((o) => o.map((r) => r.row))).toEqual([[2, 4], [3]]);
  });

  it("keeps each row with no order number on its own, however many there are", () => {
    const rows = parseImportCsv(csvOf(...Array.from({ length: 25 }, () => ",2025-01-15,buy@shop.test,Oil,1")));
    expect(groupIntoOrders(rows)).toHaveLength(25);
  });

  it("takes 20 lines in an order and refuses 21, naming the order", () => {
    expect(groupIntoOrders(parseImportCsv(csvOf(...order("SO-1", 20))))).toHaveLength(1);
    expect(() => groupIntoOrders(parseImportCsv(csvOf(...order("SO-BIG", 21))))).toThrow(/Order "SO-BIG" has 21 lines/);
    expect(() => groupIntoOrders(parseImportCsv(csvOf(...order("SO-BIG", 21))))).toThrow(ImportFormatError);
  });
});

describe("packIntoBatches", () => {
  const pack = (...sizes: number[]): ImportRow[][] => packIntoBatches(groupIntoOrders(parseImportCsv(csvOf(...sizes.flatMap((n, i) => order(`SO-${i}`, n))))));

  it("fills a batch with exactly 50 rows", () => {
    expect(pack(...Array.from({ length: 120 }, () => 1)).map((b) => b.length)).toEqual([50, 50, 20]);
  });

  it("never splits an order: a batch closes early when the next order doesn't fit", () => {
    const batches = pack(20, 20, 20, 10);
    expect(batches.map((b) => b.length)).toEqual([40, 30]);
    const batchesOfOrder = new Map<string, Set<number>>();
    batches.forEach((b, i) => b.forEach((r) => batchesOfOrder.set(r.order_number, (batchesOfOrder.get(r.order_number) ?? new Set()).add(i))));
    expect([...batchesOfOrder.values()].every((s) => s.size === 1)).toBe(true);
  });

  it("the biggest import fits one sendBatch call: at most 100 messages, 128 KB each and 256 KB in all", () => {
    // 1,000 rows in about 100,000 bytes, in orders that pack badly (17 lines:
    // only two fit in a batch).
    const rows = Array.from({ length: 1000 }, (_, i) => `SO-${Math.floor(i / 17)},2025-01-15,buy@shop.test,${"P".repeat(50)},1,1234.56`);
    const csv = [PRICE_HEADER, ...rows].join("\n");
    expect(csv.length).toBeGreaterThan(90_000);
    const messages = buildMessages(TENANT, IMPORT_ID, packIntoBatches(groupIntoOrders(parseImportCsv(csv))));
    const sizes = messages.map((m) => JSON.stringify(m).length);
    expect(messages.length).toBeLessThanOrEqual(100);
    expect(Math.max(...sizes)).toBeLessThan(128_000);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThan(256_000);
  });
});

describe("ImportMessageSchema", () => {
  const [message] = buildMessages(TENANT, IMPORT_ID, [parseImportCsv(csvOf(...order("SO-1", 2)))]);

  it("accepts what buildMessages makes, even after a trip through JSON", () => {
    expect(ImportMessageSchema.parse(JSON.parse(JSON.stringify(message)))).toEqual(message);
  });

  it("carries unit_price through to the message, and is valid without it", () => {
    const line = order("SO-1", 1)[0]!;
    const [priced] = buildMessages(TENANT, IMPORT_ID, [parseImportCsv([PRICE_HEADER, `${line},560.50`, `${line},`].join("\n"))]);
    const received = ImportMessageSchema.parse(JSON.parse(JSON.stringify(priced)));
    expect(received.rows.map((r) => r.unit_price)).toEqual(["560.50", undefined]);
  });

  it.each([
    ["no tenant envelope", { tenant: undefined }],
    ["an envelope with no company", { tenant: { ...TENANT, orgId: "" } }],
    ["an unknown version", { v: 2 }],
    ["an import ID that isn't one", { importId: "1" }],
    ["no rows", { rows: [] }],
    ["more than 50 rows", { rows: Array.from({ length: ROWS_PER_MESSAGE + 1 }, () => message!.rows[0]) }],
  ])("refuses a message with %s", (_name, change) => {
    expect(ImportMessageSchema.safeParse({ ...message, ...change }).success).toBe(false);
  });
});

it("sha256Hex gives the well-known fingerprint of 'abc'", async () => {
  expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
