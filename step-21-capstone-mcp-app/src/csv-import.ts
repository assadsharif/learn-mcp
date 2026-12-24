// CSV imports (Queues): a stock count or a supplier price list.
//
// start_csv_import checks the file's SHAPE here (size, header, columns, a line
// repeated) and refuses a broken file whole, because the person can fix it at
// once. The VALUES (is there such a product? is this a number?) are checked by
// the queue consumer, line by line, so one bad line never stops the good ones.
//
// ImportMessageSchema is the agreement between the two halves: the tool sends
// messages of this shape and the consumer parses them with the same schema.
import { z } from "zod";
import { type TenantEnvelope, TenantEnvelopeSchema } from "./tenant-context";

export const IMPORT_KINDS = ["stock_count", "price_list"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export const HEADERS: Record<ImportKind, string[]> = {
  stock_count: ["sku", "counted"],
  price_list: ["supplier", "sku", "unit_cost"],
};

// The CSV travels inside the tool call, so it passes through the model's
// context: the limits keep it small. They also keep one import's messages
// inside one sendBatch call (at most 100 messages and 256 KB), which is
// accepted or refused as a whole, so an import is never half queued.
export const MAX_CSV_BYTES = 100_000;
export const MAX_IMPORT_ROWS = 2000;
export const ROWS_PER_MESSAGE = 40;
const MAX_FIELD_LENGTH = 200;

// Something is wrong with the file. The message is written for the person.
export class ImportFormatError extends Error {}

// One CSV line, its fields still text exactly as typed (only trimmed). `line`
// is its number in the file, so an error can point at the right place.
const RowSchema = z.object({ line: z.number().int().min(2), fields: z.array(z.string().max(MAX_FIELD_LENGTH)) });
export type ImportRow = z.infer<typeof RowSchema>;

export const ImportMessageSchema = z.object({
  // The version of this shape: messages can still be waiting when a new version
  // is deployed.
  v: z.literal(1),
  // Whose work this is: company, user, request. Never the role, which the
  // consumer looks up again when the work runs.
  tenant: TenantEnvelopeSchema,
  importId: z.uuid(),
  kind: z.enum(IMPORT_KINDS),
  rows: z.array(RowSchema).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof ImportMessageSchema>;

type CsvRecord = { line: number; fields: string[] };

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

// The file's lines, or an ImportFormatError that says what to fix.
export function readImport(kind: ImportKind, csv: string): ImportRow[] {
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > MAX_CSV_BYTES) throw new ImportFormatError(`The file is ${bytes} bytes; the limit is ${MAX_CSV_BYTES}. Split it into smaller files.`);
  const [head, ...records] = parseCsv(csv);
  const expected = HEADERS[kind];
  if (!head || head.fields.map((f) => f.toLowerCase()).join(",") !== expected.join(",")) {
    throw new ImportFormatError(`The first line must be exactly: ${expected.join(",")}`);
  }
  if (records.length === 0) throw new ImportFormatError("The file has a header but no lines under it.");
  if (records.length > MAX_IMPORT_ROWS) throw new ImportFormatError(`The file has ${records.length} lines; the limit is ${MAX_IMPORT_ROWS}. Split it into smaller files.`);
  const seen = new Map<string, number>();
  for (const { line, fields } of records) {
    if (fields.length !== expected.length) throw new ImportFormatError(`Line ${line} has ${fields.length} column(s); it must have ${expected.length}: ${expected.join(",")}`);
    if (fields.some((f) => f.length > MAX_FIELD_LENGTH)) throw new ImportFormatError(`Line ${line} has a value longer than ${MAX_FIELD_LENGTH} characters.`);
    // The same product twice: messages can run in any order, so we couldn't
    // say which line would win.
    const key = fields.slice(0, -1).join("\n").toUpperCase();
    const first = seen.get(key);
    if (first !== undefined) throw new ImportFormatError(`Lines ${first} and ${line} are for the same thing (${fields.slice(0, -1).join(", ")}). Keep one of them.`);
    seen.set(key, line);
  }
  return records;
}

export function toMessages(tenant: TenantEnvelope, importId: string, kind: ImportKind, rows: ImportRow[]): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) messages.push({ v: 1, tenant, importId, kind, rows: rows.slice(i, i + ROWS_PER_MESSAGE) });
  return messages;
}
