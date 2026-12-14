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
import { type HandlerContext, type TenantContext, tenantObjectName, tenantOf } from "./tenant-context";

export const DraftLineSchema = z.object({
  product: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(1000),
});
export type DraftLine = z.infer<typeof DraftLineSchema>;

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Storage lives in this object's own SQLite database, which survives
    // sleep, restarts and deploys. Class fields would not: memory is wiped a
    // few seconds after the last call. Creating the table before any call is
    // let in means no method ever sees a missing table.
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_lines (
          product  TEXT PRIMARY KEY,
          quantity INTEGER NOT NULL CHECK (quantity > 0)
        )`);
    });
  }

  // Adds a product to the draft, or raises its quantity if it is already
  // there. Checked again here, not only in the tool: the object must never
  // trust its caller's input shape.
  async addLine(line: DraftLine): Promise<DraftLine[]> {
    const { product, quantity } = DraftLineSchema.parse(line);
    this.ctx.storage.sql.exec(
      `INSERT INTO draft_lines (product, quantity) VALUES (?, ?)
       ON CONFLICT (product) DO UPDATE SET quantity = quantity + excluded.quantity`,
      product,
      quantity,
    );
    return this.viewDraft();
  }

  async viewDraft(): Promise<DraftLine[]> {
    return this.ctx.storage.sql
      .exec<DraftLine>(`SELECT product, quantity FROM draft_lines ORDER BY product`)
      .toArray()
      .map((row) => ({ product: row.product, quantity: row.quantity }));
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

// The form tool handlers use.
export function userStateOf(ctx: HandlerContext): DurableObjectStub<UserState> {
  return userStateFor(tenantOf(ctx));
}
