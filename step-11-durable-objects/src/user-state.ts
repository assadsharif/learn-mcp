// UserState (step 11): one Durable Object per signed-in person IN a company,
// named org:<orgId>:user:<userId>. It holds the small, per-user state that
// must be exact and survive between tool calls: the draft order (instruction
// 4) and the rate-limit counter (instruction 5). Business records stay in
// Neon; this is not a database for orders.
//
// Why a Durable Object and not Worker memory or KV: the /mcp handler is
// stateless (each request is forgotten), and KV can be up to a minute stale.
// One object per name handles its calls one at a time, so its reads and
// writes are exact.
import { DurableObject, exports } from "cloudflare:workers";
import { z } from "zod";
import { logEvent } from "./log";
import { MAX_ORDER_LINES, ORDER_NUMBER_PATTERN } from "./orders";
import { type HandlerContext, type TenantContext, tenantObjectName, tenantOf } from "./tenant-context";

// The same limits create_order has, so a draft that fits here can always be
// submitted: up to 20 lines, 1 to 1000 of each product.
export const MAX_DRAFT_LINES = MAX_ORDER_LINES;
export const MAX_QUANTITY = 1000;

// The write-tool rate limit (instruction 5): at most this many write calls
// per person per company in any 60 seconds.
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

// A draft untouched this long is thrown away by the object's alarm
// (instruction 6).
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type SlotResult = { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number };

export const DraftLineSchema = z.object({
  product: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
});
export type DraftLine = z.infer<typeof DraftLineSchema>;

const EmailSchema = z.email().max(200);
const OrderNumberSchema = z.string().trim().regex(ORDER_NUMBER_PATTERN);

export const DraftSchema = z.object({
  lines: z.array(DraftLineSchema),
  customer_email: z.string().nullable(),
  // When the draft last changed (ISO time), or null for an empty draft.
  updated_at: z.string().nullable(),
  // Set while submit_draft is saving this draft as that order number; see
  // beginSubmit. Null otherwise.
  submitting_order_number: z.string().nullable(),
});
export type Draft = z.infer<typeof DraftSchema>;

// A refusal the tool passes on to the model word for word: what was wrong and
// what to do next. Nothing in the draft changed.
export type Refusal = { ok: false; message: string };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Storage lives in this object's own SQLite database, which survives
    // sleep, restarts and deploys. Class fields would not: memory is wiped a
    // few seconds after the last call. Creating the tables before any call is
    // let in means no method ever sees a missing table.
    ctx.blockConcurrencyWhile(async () => {
      // product_key is the name in lower case, so "cooking oil 1l" and
      // "Cooking Oil 1L" are one line, as create_order treats them.
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_lines (
          product_key TEXT PRIMARY KEY,
          product     TEXT NOT NULL,
          quantity    INTEGER NOT NULL CHECK (quantity > 0)
        )`);
      // One row at most (id = 1): the draft's customer and bookkeeping.
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_meta (
          id                      INTEGER PRIMARY KEY CHECK (id = 1),
          customer_email          TEXT,
          updated_at              INTEGER,
          submitting_order_number TEXT
        )`);
      // One row per write call in the last minute (time in ms), for the
      // rate limit. Never more than WRITE_LIMIT rows stay.
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS write_calls (at INTEGER NOT NULL)`);
    });
  }

  // The rate limit, as a SLIDING window: a write is allowed if fewer than
  // WRITE_LIMIT writes happened in the 60 seconds before it. (A fixed
  // per-minute counter would let 20 calls at 0:59 and 20 more at 1:00 through,
  // 40 in two seconds.) The whole check-and-record runs with no await, and
  // this object takes one call at a time, so 25 calls arriving together are
  // counted one by one: exactly 20 pass. KV, which can show an old count, or
  // a field in memory, which is wiped when the object sleeps, couldn't promise
  // that.
  //
  // `now` is only for tests that move the clock; the tools never pass it.
  async takeWriteSlot(now: number = Date.now()): Promise<SlotResult> {
    const since = now - WRITE_WINDOW_MS;
    this.ctx.storage.sql.exec(`DELETE FROM write_calls WHERE at <= ?`, since);
    const { n, oldest } = this.ctx.storage.sql
      .exec<{ n: number; oldest: number | null }>(`SELECT count(*) AS n, min(at) AS oldest FROM write_calls`)
      .one();
    if (n >= WRITE_LIMIT) {
      // A slot frees when the oldest call in the window turns 60 seconds old.
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000)) };
    }
    this.ctx.storage.sql.exec(`INSERT INTO write_calls (at) VALUES (?)`, now);
    return { ok: true, remaining: WRITE_LIMIT - n - 1 };
  }

  // Adds a product to the draft, or raises its quantity if it is already
  // there, and optionally sets the customer. Inputs are checked again here,
  // not only in the tool: the object never trusts its caller's shapes.
  async addLine(line: DraftLine, customerEmail?: string): Promise<{ ok: true; draft: Draft } | Refusal> {
    const { product, quantity } = DraftLineSchema.parse(line);
    const email = customerEmail === undefined ? undefined : EmailSchema.parse(customerEmail);
    const meta = this.meta();
    if (meta.submitting_order_number) {
      return {
        ok: false,
        message: `This draft is being submitted as order ${meta.submitting_order_number}, so it can't change now. Call submit_draft again with order_number ${meta.submitting_order_number} to finish, or clear_draft to start over. Nothing was changed.`,
      };
    }
    const key = product.toLowerCase();
    const existing = this.ctx.storage.sql.exec<{ quantity: number }>(`SELECT quantity FROM draft_lines WHERE product_key = ?`, key).toArray()[0];
    if (existing && existing.quantity + quantity > MAX_QUANTITY) {
      return {
        ok: false,
        message: `"${product}" would reach ${existing.quantity + quantity}, but one line can hold at most ${MAX_QUANTITY}. Nothing was changed. Split the order, or clear_draft and rebuild it.`,
      };
    }
    if (!existing && this.lineCount() >= MAX_DRAFT_LINES) {
      return {
        ok: false,
        message: `The draft already has ${MAX_DRAFT_LINES} products, the most one order can hold. Nothing was changed. Submit this draft first, then start another.`,
      };
    }
    // Both writes, and the meta update, happen with no await in between, so
    // Cloudflare commits them together: the draft is never half changed.
    this.ctx.storage.sql.exec(
      `INSERT INTO draft_lines (product_key, product, quantity) VALUES (?, ?, ?)
       ON CONFLICT (product_key) DO UPDATE SET quantity = quantity + excluded.quantity`,
      key,
      product,
      quantity,
    );
    await this.touch(email);
    return { ok: true, draft: this.read() };
  }

  async viewDraft(): Promise<Draft> {
    return this.read();
  }

  // Throws the whole draft away, including an unfinished submit. Returns how
  // many lines it held.
  async clearDraft(): Promise<number> {
    const n = this.lineCount();
    this.ctx.storage.sql.exec(`DELETE FROM draft_lines`);
    this.ctx.storage.sql.exec(`DELETE FROM draft_meta`);
    // No draft, nothing to expire: the object can sleep with no alarm.
    await this.ctx.storage.deleteAlarm();
    return n;
  }

  // Step 1 of submit_draft, BEFORE anything is written to Neon: checks the
  // draft can be submitted and records which order number it is being saved
  // as. That record is what makes a retry safe: if the save worked but the
  // draft was never cleared, the next try with the same number knows the
  // "duplicate" from Neon is its own earlier save (resumed = true).
  async beginSubmit(
    orderNumber: string,
    customerEmail?: string,
  ): Promise<{ ok: true; resumed: boolean; lines: DraftLine[]; customerEmail: string } | Refusal> {
    const number = OrderNumberSchema.parse(orderNumber);
    const given = customerEmail === undefined ? undefined : EmailSchema.parse(customerEmail);
    const draft = this.read();
    if (draft.lines.length === 0) {
      return { ok: false, message: "The draft is empty, so there is nothing to submit. Add products with add_to_draft first." };
    }
    const email = given ?? draft.customer_email;
    if (!email) {
      return {
        ok: false,
        message: "The draft has no customer yet. Ask the user for the customer's email, then call submit_draft again with customer_email. Nothing was created.",
      };
    }
    const pending = draft.submitting_order_number;
    if (pending && pending !== number) {
      return {
        ok: false,
        message: `This draft is already being submitted as order ${pending}. Call submit_draft with order_number ${pending} to finish that, or clear_draft to start over. Nothing was created.`,
      };
    }
    this.ctx.storage.sql.exec(
      `INSERT INTO draft_meta (id, customer_email, updated_at, submitting_order_number) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET customer_email = excluded.customer_email, submitting_order_number = excluded.submitting_order_number`,
      email,
      Date.now(),
      number,
    );
    await this.touch(); // starting a submit counts as using the draft
    return { ok: true, resumed: pending === number, lines: draft.lines, customerEmail: email };
  }

  // The save was refused (unknown customer or product, number already used by
  // another order): unlock the draft so the user can fix it.
  async abandonSubmit(orderNumber: string): Promise<void> {
    this.ctx.storage.sql.exec(`UPDATE draft_meta SET submitting_order_number = NULL WHERE submitting_order_number = ?`, orderNumber);
    if (this.lineCount() > 0) await this.touch();
  }

  // Step 3 of submit_draft, only AFTER Neon has saved the order: clears the
  // draft. Only for the number that was begun, so a stale call can't wipe a
  // newer draft. Returns whether it cleared anything.
  async finishSubmit(orderNumber: string): Promise<boolean> {
    if (this.meta().submitting_order_number !== orderNumber) return false;
    await this.clearDraft();
    return true;
  }

  private meta(): { customer_email: string | null; updated_at: number | null; submitting_order_number: string | null } {
    const row = this.ctx.storage.sql
      .exec<{ customer_email: string | null; updated_at: number | null; submitting_order_number: string | null }>(
        `SELECT customer_email, updated_at, submitting_order_number FROM draft_meta WHERE id = 1`,
      )
      .toArray()[0];
    return row ?? { customer_email: null, updated_at: null, submitting_order_number: null };
  }

  private lineCount(): number {
    return this.ctx.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM draft_lines`).one().n;
  }

  // Every change to the draft goes through here: it records the time and
  // moves the clean-up alarm to 24 hours from now. An object has ONE alarm,
  // so setting it again replaces the old time; a draft that keeps being used
  // never expires.
  private async touch(customerEmail?: string): Promise<void> {
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO draft_meta (id, customer_email, updated_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET customer_email = coalesce(excluded.customer_email, customer_email), updated_at = excluded.updated_at`,
      customerEmail ?? null,
      now,
    );
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
  }

  // Cloudflare calls this when the alarm time comes, waking the object if it
  // was asleep (memory gone, storage and alarm kept). It may run more than
  // once for one alarm (retries are at least once), so it decides from what
  // is stored NOW, never from what it did before: running it twice is the
  // same as once.
  override async alarm(): Promise<void> {
    const now = Date.now();
    // Old rate-limit rows are useless after a minute; drop them while awake.
    this.ctx.storage.sql.exec(`DELETE FROM write_calls WHERE at <= ?`, now - WRITE_WINDOW_MS);

    const { updated_at } = this.meta();
    if (updated_at === null && this.lineCount() === 0) return; // nothing to clean, no new alarm

    const due = (updated_at ?? 0) + DRAFT_TTL_MS;
    if (due > now) {
      // Touched since this alarm was set (or it fired early): not stale yet.
      // Wait the time that's left.
      await this.ctx.storage.setAlarm(due);
      return;
    }
    // Untouched for 24 hours: clear it, even if a submit was left unfinished.
    // That's safe: if the order did reach Neon it stays there, and a late
    // submit_draft just finds an empty draft, so no order is ever made twice.
    // Keeping a locked draft instead would keep it forever.
    const lines = await this.clearDraft();
    logEvent({ event: "draft_expired", object: this.ctx.id.name, outcome: "ok", count: lines });
  }

  private read(): Draft {
    const lines = this.ctx.storage.sql
      .exec<DraftLine>(`SELECT product, quantity FROM draft_lines ORDER BY product_key`)
      .toArray()
      .map((row) => ({ product: row.product, quantity: row.quantity }));
    const meta = this.meta();
    return {
      lines,
      customer_email: meta.customer_email,
      updated_at: meta.updated_at === null ? null : new Date(meta.updated_at).toISOString(),
      submitting_order_number: meta.submitting_order_number,
    };
  }
}

// The signed-in person's own object. The name comes ONLY from the verified
// tenant (the token's company and subject), never from tool input: if a tool
// took a userId or orgId argument, the model, or text it read, could open
// another person's draft. Same user ID in two companies = two names = two
// objects, because the company is part of the name.
export function userStateFor(tenant: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return userStateNamespace().getByName(tenantObjectName(tenant));
}

// The form tool handlers use.
export function userStateOf(ctx: HandlerContext): DurableObjectStub<UserState> {
  return userStateFor(tenantOf(ctx));
}

// At run time exports.UserState is this Worker's own Durable Object namespace
// (cloudflare.config.ts declares the class). The generated types can't know
// that, because the config names the entry module by path, and importing the
// module there instead makes Env refer to itself. So we state the type once,
// here, and fail loudly if the class was ever left out of the config.
function userStateNamespace(): DurableObjectNamespace<UserState> {
  const ns = exports.UserState as unknown as DurableObjectNamespace<UserState> | undefined;
  if (!ns) throw new Error("UserState is not exported: check `exports` in cloudflare.config.ts.");
  return ns;
}
