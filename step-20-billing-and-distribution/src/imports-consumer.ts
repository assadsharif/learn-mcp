// The queue consumer (step 12, instruction 5): saves the orders that
// bulk_import_orders put on the queue. Cloudflare calls the Worker's queue()
// handler (src/index.ts) with a batch of messages, and this file handles them
// one by one.
//
// WHICH ERRORS RETRY? One rule: would trying again later help?
//
//   Yes -> the code THROWS, and the message is retried (then, after the last
//          retry, moved to the dead-letter queue):
//            Neon or Hyperdrive doesn't answer, or drops the connection
//            D1 can't be read, so we can't tell who is still a member
//            the company's database isn't connected to this Worker
//   No  -> the answer is RECORDED, and the message is acknowledged:
//            a bad date, an unknown customer or product, a number already used
//            the person was removed or demoted
//            the import isn't this company's, or isn't this person's
//            a message that isn't in the shape we send
//
// WHY A REPEATED MESSAGE IS HARMLESS. A queue delivers at least once: if the
// Worker saves the orders and then stops before msg.ack(), the same message
// comes again. Each message is one transaction that saves its orders AND one
// row per CSV line in order_import_rows, whose key is (company, import, line
// number). So either both are there or neither is, and a line already in that
// table is skipped.
import type { Client } from "pg";
import { forEnvelope } from "./db";
import { type LineProblems, checkOrder, explainAll, ordersIn } from "./import-check";
import { type LineResult, finishIfComplete, lockImport, markRunning, recordLines, recordedLines, stopImport } from "./import-store";
import { type ImportMessage, ImportMessageSchema, type ImportRow } from "./imports";
import { errorCode, logEvent } from "./log";
import { canImportOrders, currentRole } from "./member-role";
import { PLAN_ENDED, planDropped } from "./plans";
import { ORDER_NUMBER_PATTERN, createOrder } from "./orders";

// The names in cloudflare.config.ts (test/node/import-check.test.ts checks
// that they match).
export const IMPORT_QUEUE = "learn-mcp-step-20-order-imports";
export const DEAD_LETTER_QUEUE = "learn-mcp-step-20-order-imports-dlq";

const RETRY_SECONDS = 30;
export const GAVE_UP = "The server couldn't save this line after several tries. Import it again.";

export async function handleQueue(batch: MessageBatch): Promise<void> {
  const handle = batch.queue === IMPORT_QUEUE ? importOrders : batch.queue === DEAD_LETTER_QUEUE ? giveUp : null;
  if (!handle) {
    // A wrong name in the config. Keep the messages: we don't know whose they are.
    logEvent({ event: "queue_unknown", outcome: "error" });
    batch.retryAll();
    return;
  }
  // Each message is acknowledged or retried by itself, so one that fails
  // never makes the others run again.
  for (const msg of batch.messages) {
    const parsed = ImportMessageSchema.safeParse(msg.body);
    if (!parsed.success) {
      logEvent({ event: "import_message", outcome: "bad_shape" });
      msg.ack();
      continue;
    }
    const line = { event: handle === giveUp ? "import_gave_up" : "import_message", orgId: parsed.data.tenant.orgId, requestId: parsed.data.tenant.requestId, importId: parsed.data.importId, count: parsed.data.rows.length };
    try {
      const outcome = await handle(parsed.data);
      logEvent({ ...line, outcome });
      msg.ack();
    } catch (err) {
      logEvent({ ...line, outcome: "retry", code: errorCode(err) });
      // The main queue waits a little longer each time, so a sleeping
      // database can wake. The dead-letter queue uses its own long delay,
      // from cloudflare.config.ts.
      if (handle === giveUp) msg.retry();
      else msg.retry({ delaySeconds: RETRY_SECONDS * msg.attempts });
    }
  }
}

// One message of the main queue: everything below happens in one transaction
// in the company's own database, or not at all.
async function importOrders({ tenant, importId, plan: startedOn, rows }: ImportMessage): Promise<string> {
  return forEnvelope(tenant, async (db, orgId, planNow) => {
    // The import must be THIS company's and THIS person's. This is the guard
    // between companies: a mismatch writes nothing.
    const found = await lockImport(db, orgId, importId, tenant.userId);
    if (!found) return "mismatch";

    const done = await recordedLines(db, orgId, importId);
    const todo = rows.filter((r) => !done.has(r.row));
    if (todo.length === 0) return "already_done";

    if (found.status !== "queued" && found.status !== "running") {
      // Stopped earlier: these lines get the same reason and no order is saved.
      await recordLines(db, orgId, importId, failAll(todo, stopped(found.stopReason)));
      return "stopped";
    }

    // Asked now, right before writing, not when the import began.
    const role = await currentRole(tenant.userId, orgId);
    if (!canImportOrders(role)) {
      const why =
        role === null
          ? "The person who started this import is no longer a member of the company."
          : "The person who started this import is no longer an admin of the company.";
      await stopImport(db, orgId, importId, why);
      await recordLines(db, orgId, importId, failAll(todo, stopped(why)));
      return "refused";
    }

    // Step 20: is the company still on a plan as big as the one this began on?
    if (planDropped(startedOn, planNow)) {
      await stopImport(db, orgId, importId, PLAN_ENDED);
      await recordLines(db, orgId, importId, failAll(todo, stopped(PLAN_ENDED)));
      return "plan_ended";
    }

    await markRunning(db, orgId, importId);
    const today = new Date().toISOString().slice(0, 10);
    for (const lines of ordersIn(todo)) {
      const problems = await saveOrder(db, orgId, lines, today);
      await recordLines(db, orgId, importId, lines.map((l) => result(l, problems?.get(l.row))));
    }
    await finishIfComplete(db, orgId, importId);
    return "ok";
  });
}

// Saves one order, or says why each of its lines wasn't imported (null = saved).
async function saveOrder(db: Client, orgId: string, lines: ImportRow[], today: string): Promise<LineProblems | null> {
  const checked = checkOrder(lines, today);
  if (!checked.ok) return checked.problems;

  // A savepoint, so an error in this order undoes this order only.
  await db.query("SAVEPOINT one_order");
  let created;
  try {
    created = await createOrder(db, orgId, checked.order);
  } catch (err) {
    // SQLSTATE classes 22 (bad data) and 23 (a broken rule): this order can
    // never be saved. Anything else may pass, so the whole message retries.
    if (!/^2[23]/.test(errorCode(err))) throw err;
    await db.query("ROLLBACK TO SAVEPOINT one_order");
    logEvent({ event: "import_order", orgId, outcome: "db_refused", code: errorCode(err) });
    return failAllAs(lines, "The database refused this order.");
  }
  await db.query("RELEASE SAVEPOINT one_order");
  if (created.ok) return null;

  switch (created.reason) {
    case "customer":
      return failAllAs(lines, `No customer with the email ${checked.order.customerEmail}.`);
    case "duplicate":
      // Never our own earlier try: an order and its lines in
      // order_import_rows are saved together, and recorded lines were
      // skipped above. So another order really has this number.
      return failAllAs(lines, `Order number ${checked.order.orderNumber} already exists.`);
    case "products": {
      const missing = new Set(created.missing);
      const bad = lines.filter((l) => missing.has(l.product));
      return explainAll(lines, new Map(bad.map((l) => [l.row, `No product named ${JSON.stringify(l.product)}.`])));
    }
  }
}

// One message of the dead-letter queue: its retries ran out, so its lines are
// recorded as failed and the import can finish. No orders are tried again. The
// person's role isn't checked, because this writes no business data, only the
// outcome of work that is over.
async function giveUp({ tenant, importId, rows }: ImportMessage): Promise<string> {
  return forEnvelope(tenant, async (db, orgId) => {
    const found = await lockImport(db, orgId, importId, tenant.userId);
    if (!found) return "mismatch";
    const done = await recordedLines(db, orgId, importId);
    const todo = rows.filter((r) => !done.has(r.row));
    if (todo.length === 0) return "already_done";
    const active = found.status === "queued" || found.status === "running";
    await recordLines(db, orgId, importId, failAll(todo, active ? GAVE_UP : stopped(found.stopReason)));
    await finishIfComplete(db, orgId, importId);
    return "lines_failed";
  });
}

const stopped = (why: string | null) => `The import was stopped. ${why ?? ""}`.trim();
const failAllAs = (lines: ImportRow[], reason: string): LineProblems => new Map(lines.map((l) => [l.row, reason]));
const failAll = (lines: ImportRow[], reason: string): LineResult[] => lines.map((l) => result(l, reason));

function result(l: ImportRow, reason?: string): LineResult {
  return {
    row: l.row,
    outcome: reason === undefined ? "imported" : "failed",
    // Only a well-formed number is kept; the line number always finds the rest.
    orderNumber: ORDER_NUMBER_PATTERN.test(l.order_number) ? l.order_number : null,
    reason: reason ?? null,
  };
}
