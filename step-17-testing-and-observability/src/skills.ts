// Skills over MCP (step 10): the skills this server offers, served through
// the SDK's own Skills extension (SkillsExtension), not hand-written handlers.
//
// What the SDK does for us: it answers skills/list and skills/get, serves
// each skill file through resources/read at skill://..., declares the
// io.modelcontextprotocol/skills capability, turns "no such skill" into a
// -32602 error, and adds ttlMs and cacheScope to every result.
//
// What we still decide, here: WHICH skills a caller sees (list/get/read below)
// and HOW their answers may be cached (cacheHint).
//
// A skill is only instructions for the model. It grants no access: the tools
// it names still check the caller's company on every call.
//
// Two skills:
//   monthly-sales-review  shared, the same file for every company
//   company-playbook      per company, built from that company's playbook
//                         (src/playbook.ts), listed only to that company

import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { type Skill, type SkillSource, SkillsExtension, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import monthlySalesReviewMd from "../skills/monthly-sales-review/SKILL.md?raw";
import { forTenant } from "./db";
import { logDbFailure } from "./log";
import { readPlaybook, renderPlaybook } from "./playbook";
import { tenantOf } from "./tenant-context";

// The shared skill: the same for every company. Its text is bundled into the
// Worker at build time ("?raw"), like the widgets, so serving it reads nothing
// from disk or network.
export const MONTHLY_SALES_REVIEW = {
  uri: "skill://stockroom/monthly-sales-review/SKILL.md",
  text: monthlySalesReviewMd,
} as const;

// Built once, when the Worker starts. skillEntry checks the frontmatter and
// computes the SHA-256 digest and size from the exact bytes we serve, so a
// client can verify the file it reads matches the entry it approved.
const monthlySalesReview: Promise<Skill> = skillEntry("stockroom/monthly-sales-review", {
  "SKILL.md": MONTHLY_SALES_REVIEW.text,
});

// The per-company skill has ONE address for every company. Which company's
// playbook it serves comes only from the caller's verified token, so there
// is no company in the URI to guess or change.
export const COMPANY_PLAYBOOK_URI = "skill://stockroom/company-playbook/SKILL.md";

type Served = { entry: Skill; text: string };

// This caller's company playbook as a SKILL.md, or undefined if the company
// hasn't saved one. The company comes from tenantOf(ctx), never from the
// request; forTenant opens the company's own database (shared or dedicated)
// with row-level security set to it.
//
// If the database fails, the caller still gets the shared skill: log the
// failure (company and error code only) and serve no playbook this time.
async function companyPlaybook(ctx: ServerContext): Promise<Served | undefined> {
  let playbook;
  try {
    playbook = await forTenant(ctx, (db, orgId) => readPlaybook(db, orgId));
  } catch (err) {
    logDbFailure("skills:company-playbook", tenantOf(ctx).orgId, err);
    return undefined;
  }
  if (!playbook) return undefined;
  const text = renderPlaybook(playbook);
  // Built per request from the current row, so its digest changes when the
  // playbook does, and a client knows to ask the user to approve it again.
  return { entry: await skillEntry("stockroom/company-playbook", { "SKILL.md": text }), text };
}

// Every skill this caller may see: the shared one, plus their company's
// playbook if it has one.
async function skillsFor(ctx: ServerContext): Promise<Served[]> {
  const shared: Served = { entry: await monthlySalesReview, text: MONTHLY_SALES_REVIEW.text };
  const playbook = await companyPlaybook(ctx);
  return playbook ? [shared, playbook] : [shared];
}

// Only the skill asked for, so reading the shared skill never touches the database.
async function served(uri: string, ctx: ServerContext): Promise<Served | undefined> {
  if (uri === MONTHLY_SALES_REVIEW.uri) return { entry: await monthlySalesReview, text: MONTHLY_SALES_REVIEW.text };
  if (uri === COMPANY_PLAYBOOK_URI) return companyPlaybook(ctx);
  return undefined;
}

const source: SkillSource = {
  async list(_params, ctx) {
    return { skills: (await skillsFor(ctx)).map((s) => s.entry) };
  },
  // undefined means "not served": the SDK answers -32602 for skills/get.
  async get(uri, ctx) {
    return (await served(uri, ctx))?.entry;
  },
  // undefined means "not served": the SDK answers resource-not-found.
  async read(uri, ctx) {
    const skill = await served(uri, ctx);
    return skill && { text: skill.text, mimeType: "text/markdown" };
  },
};

// One extension per server, so it carries ONE cache hint for all its skills.
// "private": the list and the playbook depend on who is asking, and a shared
// cache must never hand one company's skills to another.
// ttlMs 0: don't reuse an answer, so a changed skill shows up on the next call.
const skills = new SkillsExtension({ source, cacheHint: { ttlMs: 0, cacheScope: "private" } });

// Called from createServer() for each request's fresh McpServer. The
// extension itself is created once (above); attach only wires it in.
export function registerSkills(server: McpServer): void {
  skills.attach(server);
}
