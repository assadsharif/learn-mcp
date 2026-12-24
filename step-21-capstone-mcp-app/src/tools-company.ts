// The company tools: who is here, the settings, and adding or removing people.
// The role is the one THIS request read from the membership table, so a
// demoted manager is refused on their very next call.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { ROLES } from "./auth";
import { MyCompanySchema, getCompanySettings, inviteMember, listMyCompanies, removeMember, updateCompanySettings } from "./company";
import { ConfirmTokenSchema, confirmFirst } from "./confirm";
import { errorCode, logDbFailure, logEvent } from "./log";
import { MemberSchema, listMembers } from "./members";
import { type Settings, SettingsSchema } from "./settings";
import { type HandlerContext, tenantOf } from "./tenant-context";
import { ADDS_ONCE, CONSEQUENTIAL, Limit, Offset, READ_ONLY, answer, managerOnly, toolError } from "./tool-kit";

function authDbError(tool: string, ctx: HandlerContext, err: unknown) {
  logEvent({ event: "tool_failed", tool, orgId: tenantOf(ctx).orgId, outcome: "d1_error", code: errorCode(err) });
  return toolError("The members database didn't answer. Nothing was changed. Wait a moment and try again.");
}

const settingsText = (s: Settings) =>
  `Currency: ${s.currency}. A late delivery is reminded every ${s.reminderDays} day(s).` +
  (s.updatedAt ? ` Last changed ${s.updatedAt.slice(0, 10)}.` : " These are the defaults; no manager has changed them yet.");
const Email = z.email({ error: "must be the person's email address, for example sara@example.com" }).max(200);

export function registerCompanyTools(server: McpServer): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies the user belongs to, their role in each (manager or staff), and which one this connection works in. A connection works in ONE company, chosen when the app was connected; no tool can switch it. To work in another company, the user disconnects Stockroom Inventory in this app, connects it again and picks that company.",
      inputSchema: z.object({}),
      outputSchema: z.object({ companies: z.array(MyCompanySchema) }),
      annotations: READ_ONLY,
    },
    async (_args, ctx) => {
      let companies;
      try {
        companies = await listMyCompanies(ctx);
      } catch (err) {
        return authDbError("list_my_companies", ctx, err);
      }
      const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? ", the company this connection works in" : ""}`);
      const more = companies.length > 1 ? "\nTo work in another company, disconnect Stockroom Inventory in this app and connect it again, then pick that company." : "";
      return answer(`You belong to:\n${lines.join("\n")}${more}`, { companies });
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description: "List the people in the user's company with their name, email, role (manager or staff) and when they joined. Only managers may use it.",
      inputSchema: z.object({ limit: Limit(100, 50), offset: Offset }),
      outputSchema: z.object({ members: z.array(MemberSchema), nextOffset: z.number().int().optional() }),
      annotations: READ_ONLY,
    },
    async ({ limit, offset }, ctx) => {
      const { orgId, role } = tenantOf(ctx);
      if (role !== "manager") return managerOnly("list the people in the company");
      let page;
      try {
        page = await listMembers(env.AUTH_DB, orgId, limit, offset);
      } catch (err) {
        return authDbError("list_company_members", ctx, err);
      }
      const next = page.hasMore ? { nextOffset: offset + limit } : {};
      const lines = page.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}, joined ${m.joinedAt.slice(0, 10)}`);
      return answer(`${page.members.length} member(s):\n${lines.join("\n")}${page.hasMore ? `\nMore: call again with offset ${offset + limit}.` : ""}`, { members: page.members, ...next });
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description: "Get the company's settings: the currency its amounts are in, and how many days a late delivery waits between reminders. Anyone in the company may read them.",
      inputSchema: z.object({}),
      outputSchema: z.object({ settings: SettingsSchema, source: z.enum(["cache", "database"]) }),
      annotations: READ_ONLY,
    },
    async (_args, ctx) => {
      try {
        const read = await getCompanySettings(ctx);
        return answer(settingsText(read.settings), read);
      } catch (err) {
        logDbFailure("get_company_settings", tenantOf(ctx).orgId, err);
        return toolError("The settings couldn't be read. Wait a moment and try again.");
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the company's currency or its delivery reminder interval. Only managers may do this. Give only what changes. Changing the currency relabels amounts; it does not convert them. The user must approve the change on a page first. Only call it when the user asked for this change.",
      inputSchema: z
        .object({
          currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, { error: "must be a 3-letter currency code such as PKR or USD" }).optional().describe("The new currency, as a 3-letter code such as PKR or USD."),
          reminder_days: z.number().int().min(1).max(30).optional().describe("Days after the due date before the first reminder, and between reminders. 1 to 30."),
          confirm_token: ConfirmTokenSchema,
        })
        .refine((v) => v.currency !== undefined || v.reminder_days !== undefined, { error: "Give at least one setting to change: currency or reminder_days." }),
      outputSchema: z.object({ settings: SettingsSchema, cacheCleared: z.boolean() }),
      annotations: CONSEQUENTIAL,
    },
    async ({ currency, reminder_days, confirm_token }, ctx) => {
      if (tenantOf(ctx).role !== "manager") return managerOnly("change the company's settings");
      const what = [currency && `currency to ${currency}`, reminder_days && `reminder interval to ${reminder_days} day(s)`].filter(Boolean).join(" and ");
      const gate = await confirmFirst(ctx, { tool: "update_company_settings", args: { currency, reminder_days }, summary: `Change the company's ${what}.`, confirmToken: confirm_token });
      if (!gate.ok) return gate.reply;
      try {
        const result = await updateCompanySettings(ctx, { ...(currency ? { currency } : {}), ...(reminder_days ? { reminderDays: reminder_days } : {}) });
        return answer(`Saved. ${settingsText(result.settings)}${result.cacheCleared ? "" : " Other places may show the old settings for up to 5 minutes."}`, result);
      } catch (err) {
        logDbFailure("update_company_settings", tenantOf(ctx).orgId, err);
        return toolError("The settings couldn't be saved. Nothing was changed. Wait a moment and try again.");
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to the company",
      description:
        "Invite a person to the user's company by email, as staff or as a manager. Only managers may do this. The app sends NO email: give the user the acceptUrl to send to the person themselves. The person opens it, signs in with that same email (which must be verified) and accepts. Inviting the same email again returns the same invitation.",
      inputSchema: z.object({
        email: Email.describe("The person's email address."),
        role: z.enum(ROLES).default("staff").describe("staff (default) or manager. A manager can approve orders and manage people."),
      }),
      outputSchema: z.object({ invitation: z.object({ email: z.string(), role: z.enum(ROLES), expiresAt: z.iso.datetime(), acceptUrl: z.string(), alreadyInvited: z.boolean() }) }),
      annotations: ADDS_ONCE,
    },
    async ({ email, role }, ctx) => {
      if (tenantOf(ctx).role !== "manager") return managerOnly("invite people");
      let result;
      try {
        result = await inviteMember(ctx, email, role);
      } catch (err) {
        return authDbError("invite_member", ctx, err);
      }
      if (!result.ok) return toolError(result.message);
      const i = result.invitation;
      return answer(
        `${i.alreadyInvited ? "Already invited" : "Invited"} ${i.email} as ${i.role}, until ${i.expiresAt.slice(0, 10)}. The app sends no email: send them this link yourself: ${i.acceptUrl}\nThey must sign in with that email address, and it must be verified, before they can accept.`,
        { invitation: i },
      );
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from the company",
      description:
        "Remove a person from the user's company by email. They lose access on their very next request. Only managers may do this, and not to themselves. The user must approve it on a page first. Only call it when the user asked to remove this person.",
      inputSchema: z.object({ email: Email.describe("The email address of the person to remove."), confirm_token: ConfirmTokenSchema }),
      outputSchema: z.object({ removed: z.boolean(), email: z.string() }),
      annotations: CONSEQUENTIAL,
    },
    async ({ email, confirm_token }, ctx) => {
      if (tenantOf(ctx).role !== "manager") return managerOnly("remove people");
      const gate = await confirmFirst(ctx, { tool: "remove_member", args: { email }, summary: `Remove ${email} from the company. They lose access on their next request.`, confirmToken: confirm_token });
      if (!gate.ok) return gate.reply;
      let result;
      try {
        result = await removeMember(ctx, email);
      } catch (err) {
        return authDbError("remove_member", ctx, err);
      }
      if (!result.ok) return toolError(result.message);
      return answer(result.removed ? `Removed ${result.email}. Their next request will be refused.` : `${result.email} isn't in this company. Nothing was changed.`, { removed: result.removed, email: result.email });
    },
  );
}
