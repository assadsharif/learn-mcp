// Bulk order imports (step 12): turning CSV text into queue messages.
//
// bulk_import_orders (src/index.ts) uses this file to check the file's SHAPE:
// size, header, number of fields, and lines per order. A file that breaks
// those rules is refused whole, with nothing recorded, because the user can
// fix it at once. The VALUES (does the customer exist? is the date real?) are
// checked later by the queue consumer, row by row, so one bad row never stops
// the good ones.
//
// ImportMessageSchema is the agreement between the two halves: the tool sends
// messages of this shape, and the consumer parses them with the same schema.
//
// No Workers-only imports here, so the tests run it in plain Node.
import { z } from "zod";
import { MAX_ORDER_LINES } from "./orders.ts";
import { PLAN_IDS, type PlanId } from "./plans.ts";
import { type TenantEnvelope, TenantEnvelopeSchema } from "./tenant-context.ts";

export const IMPORT_HEADER = ["order_number", "order_date", "customer_email", "product", "quantity"] as const;
// The same header with an optional last column: the price the line was really
// sold at, so an old order keeps its own price instead of today's.
export const IMPORT_HEADER_WITH_PRICE = [...IMPORT_HEADER, "unit_price"] as const;

// The CSV travels inside the tool call, so it passes through the model's
// context: the limits keep it small. They also keep one import's messages
// inside a single sendBatch call (at most 100 messages and 256 KB): 1,000 rows
// make at most 40 messages and about 230 KB of JSON. One call is accepted or
// refused as a whole, so an import is never half queued.
export const MAX_CSV_BYTES = 100_000;
export const MAX_IMPORT_ROWS = 1000;
export const ROWS_PER_MESSAGE = 50;
export const MAX_FIELD_LENGTH = 200;

// Something is wrong with the file. The message is written for the model and
// the user: what is wrong, where, and what to do.
export class ImportFormatError extends Error {}

const RowText = z.string().max(MAX_FIELD_LENGTH);

// One CSV line, as text exactly as typed (only trimmed). `row` is its line
// number in the file, so an error can point the user at the right line.
export const ImportRowSchema = z.object({
  row: z.number().int().min(2),
  order_number: RowText,
  order_date: RowText,
  customer_email: RowText,
  product: RowText,
  quantity: RowText,
  // Left out when the file has no price for this line: the consumer then uses
  // the product's list price. Still unchecked text, like the rest.
  unit_price: RowText.min(1).optional(),
});
export type ImportRow = z.infer<typeof ImportRowSchema>;

export const ImportMessageSchema = z.object({
  // The version of this shape. Messages can still be waiting when a new
  // version is deployed, so a later shape must be able to tell them apart.
  v: z.literal(1),
  kind: z.literal("order_import_batch"),
  // Whose work this is (step 7): company, user and request. Never the role,
  // which the consumer must look up again when the work runs.
  tenant: TenantEnvelopeSchema,
  importId: z.uuid(),
  // The company's plan when the import was started (step 20). The consumer reads
  // the plan again and stops if it has dropped below this one.
  plan: z.enum(PLAN_IDS).default("free"),
  batchNo: z.number().int().min(1),
  rows: z.array(ImportRowSchema).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof ImportMessageSchema>;

export interface CsvRecord {
  line: number; // where the record starts; the file's first line is 1
  fields: string[];
}

// Excel starts UTF-8 files with this invisible character, a byte order mark.
const BYTE_ORDER_MARK = 0xfeff;

// A small CSV reader (RFC 4180): fields split by commas, records by line
// breaks. A field in double quotes may hold commas and line breaks, and ""
// inside it means one quote. Blank lines are skipped but still counted, so
// line numbers match what the user sees in their editor.
export function parseCsv(text: string): CsvRecord[] {
  const csv = text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  const endsField = (c: string | undefined) => c === undefined || c === "," || c === "\r" || c === "\n";
  const records: CsvRecord[] = [];
  let line = 1;
  let i = 0;
  while (i < csv.length) {
    const start = line;
    const fields: string[] = [];
    for (;;) {
      let field = "";
      if (csv[i] === '"') {
        const openedOn = line;
        i++;
        for (;;) {
          if (i >= csv.length) throw new ImportFormatError(`Line ${openedOn}: a quoted field is never closed. Add the missing double quote.`);
          if (csv[i] === '"' && csv[i + 1] === '"') {
            field += '"';
            i += 2;
          } else if (csv[i] === '"') {
            i++;
            break;
          } else {
            if (csv[i] === "\n") line++;
            field += csv[i++];
          }
        }
        if (!endsField(csv[i])) {
          throw new ImportFormatError(`Line ${line}: there is text after a closing double quote. Write a quote inside a quoted field as "".`);
        }
      } else {
        while (!endsField(csv[i])) field += csv[i++];
      }
      fields.push(field.trim());
      if (csv[i] !== ",") break;
      i++;
    }
    // Step over the line break: CRLF, LF, or a lone CR.
    if (csv[i] === "\r") i++;
    if (csv[i] === "\n") i++;
    line++;
    if (fields.length > 1 || fields[0] !== "") records.push({ line: start, fields });
  }
  return records;
}

const SPLIT_IT = "Split it into smaller files, keeping each order's lines together.";
const withCommas = (n: number) => n.toLocaleString("en-US");

// The whole file, checked for shape. Throws ImportFormatError at the first
// thing the user has to fix.
export function parseImportCsv(csv: string): ImportRow[] {
  // Bytes, not characters: one Urdu letter is two bytes in UTF-8.
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > MAX_CSV_BYTES) {
    throw new ImportFormatError(`The CSV is too large: ${withCommas(bytes)} bytes, and the limit is ${withCommas(MAX_CSV_BYTES)}. ${SPLIT_IT}`);
  }
  const [header, ...records] = parseCsv(csv);
  const found = header?.fields.map((f) => f.toLowerCase()).join(",");
  const columns = [IMPORT_HEADER, IMPORT_HEADER_WITH_PRICE].find((h) => h.join(",") === found);
  if (!columns) {
    throw new ImportFormatError(
      `The first line must be exactly one of these headers: ${IMPORT_HEADER.join(",")} or ${IMPORT_HEADER_WITH_PRICE.join(",")}.`,
    );
  }
  if (records.length === 0) throw new ImportFormatError("The CSV has a header but no rows. Add at least one order line.");
  if (records.length > MAX_IMPORT_ROWS) {
    throw new ImportFormatError(`The CSV has ${withCommas(records.length)} rows, and the limit is ${withCommas(MAX_IMPORT_ROWS)}. ${SPLIT_IT}`);
  }
  return records.map(({ line, fields }) => {
    if (fields.length !== columns.length) {
      throw new ImportFormatError(
        `Line ${line} has ${fields.length} field(s), but the header has ${columns.length}. If a value contains a comma, put the value in double quotes.`,
      );
    }
    const tooLong = fields.findIndex((f) => f.length > MAX_FIELD_LENGTH);
    if (tooLong !== -1) throw new ImportFormatError(`Line ${line}: ${columns[tooLong]} is longer than ${MAX_FIELD_LENGTH} characters.`);
    const [order_number, order_date, customer_email, product, quantity, unit_price] = fields as [string, string, string, string, string, string?];
    // An empty price and a missing column mean the same thing, so both leave
    // unit_price out: the consumer has one case to handle, not two.
    return { row: line, order_number, order_date, customer_email, product, quantity, ...(unit_price ? { unit_price } : {}) };
  });
}

// The rows of each order together, even when the file scatters them. A row
// with no order number can't belong to any order, so it stands alone and the
// consumer reports it as failed.
export function groupIntoOrders(rows: ImportRow[]): ImportRow[][] {
  const orders: ImportRow[][] = [];
  const byNumber = new Map<string, ImportRow[]>();
  for (const row of rows) {
    const known = row.order_number === "" ? undefined : byNumber.get(row.order_number);
    if (known) {
      known.push(row);
      continue;
    }
    const order = [row];
    orders.push(order);
    if (row.order_number !== "") byNumber.set(row.order_number, order);
  }
  const tooBig = orders.find((o) => o.length > MAX_ORDER_LINES);
  if (tooBig) {
    throw new ImportFormatError(
      `Order ${JSON.stringify(tooBig[0]!.order_number)} has ${tooBig.length} lines; an order can hold at most ${MAX_ORDER_LINES}. Split it into two order numbers.`,
    );
  }
  return orders;
}

// Batches of up to 50 rows, never splitting an order: the consumer saves an
// order and all its lines in one transaction, so it needs them in one message.
// A batch therefore closes early when the next order doesn't fit.
export function packIntoBatches(orders: ImportRow[][]): ImportRow[][] {
  const batches: ImportRow[][] = [];
  for (const order of orders) {
    const last = batches.at(-1);
    if (last && last.length + order.length <= ROWS_PER_MESSAGE) last.push(...order);
    else batches.push([...order]);
  }
  return batches;
}

export function buildMessages(tenant: TenantEnvelope, importId: string, batches: ImportRow[][], plan: PlanId = "free"): ImportMessage[] {
  return batches.map((rows, i) => ({ v: 1, kind: "order_import_batch", tenant, importId, plan, batchNo: i + 1, rows }));
}

// The file's fingerprint: the same text always gives the same 64 characters.
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
