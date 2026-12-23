# Distribution: directory submission for Stockroom (step 20)

**Status: draft.** Nothing has been submitted. This file lists what Claude's connector directory and ChatGPT's plugin directory check, what this server does about each item, and what is still missing. Claude checked it against the four official pages under References on 2026-12-23. The directories change, so check again before you submit.

## 1. Directory checklist (Claude connector directory)

Sources: Claude's review criteria and submission pages (References), and the `build-mcp-app` skill's directory checklist (`.claude/skills/build-mcp-app/references/directory-checklist.md`).

| Area | Requirement | This server | Status |
| --- | --- | --- | --- |
| Auth | OAuth (DCR or CIMD), or none. Static bearer tokens block listing. | OAuth through Better Auth; company and role come from the verified token. | Done |
| Tool annotations | Every tool has a `title` and the right `readOnlyHint` or `destructiveHint`. The portal flags tools without them. | Every tool sets a top-level `title` and all four hints. The skill's checklist asks for the title inside `annotations` too, which this server doesn't do. | Done. If the portal still flags titles, copy them into `annotations.title` |
| Tool names | 64 characters or fewer, snake or kebab case. | Snake case, all short, including `get_my_plan` and `start_upgrade`. | Done |
| Widget layout | Inline height 500px or less, no nested scroll, 44pt touch targets, WCAG AA contrast in both themes. | The plan widget is one short card with a progress bar. | To do: measure in Claude Desktop and claude.ai, light and dark |
| Theming | Transparent background, `color-scheme` meta, host CSS tokens. | The widgets import the shared `theme.css`. | To do: confirm in both themes |
| External links | Links a widget opens with `ui/open-link` can be declared as *Allowed link URIs*, but only for origins you own. Optional. | The plan widget has no link. The payment page is Stripe's origin, which we don't own, so it can't be declared: the user confirms before it opens. | Nothing to do |
| Helper tools | Widget-only tools carry `_meta.ui.visibility: ["app"]`. | No widget-only tools. | Done |
| Screenshots | 3 to 5 PNGs, 1000px wide or more, cropped to the app's response, no prompt in frame, each with its prompt sent separately. | This step has five, for the bootcamp. They are narrower than 1000px and some show the prompt. | To do: retake at 1000px or wider |
| Financial actions | A connector may not transfer money. | No tool moves money. `start_upgrade` only makes a link to Stripe's page, where the user pays. | Say this in the Compliance step |
| Listing | A documentation page, a privacy policy page, a support contact and an icon. Any paid Claude plan can submit. | Only the drafts below. | To do |

## 2. ChatGPT plugin directory

Source: OpenAI's plugin guidelines (section on commerce and monetization) and submission guide.

- OpenAI's guidelines (5.1) say plugins may sell only physical goods for now, not subscriptions. A plugin listed in the directory may not show plans, promote upgrades or link to checkout. Keep the usage limit. Drop the upgrade link from every tool result when the server is listed in the directory.
- Built: set `LISTING_MODE` to `"chatgpt"` in `cloudflare.config.ts` for the server that is listed in ChatGPT. The usage limits stay. The upgrade link, the upgrade page and the `start_upgrade` tool go. It applies to the whole Worker, so a ChatGPT listing needs its own deployment. Tested in `test/upgrade-and-cost.test.ts`.
- `get_my_plan` still shows the company's own plan and use there. Ask OpenAI's reviewers whether that counts as showing plans, or drop it from that deployment.
- The submission also needs: a verified person or business, the domain check at `/.well-known/openai-apps-challenge`, five positive and three negative test cases, a video walkthrough, icons for light and dark, privacy, terms, support and website addresses, and a test account that signs in without a code or MFA.

## 3. Privacy policy (draft, to replace before submission)

- **What we collect.** Your sign-in identity (email, name) from your company's sign-in, your company's name, the sales data your company enters or imports, and a count of tool calls per month per company for the plan limit.
- **What we don't collect.** Card details. Payment happens on Stripe's own page. We store only the Stripe Checkout session, subscription and event IDs, and the plan.
- **Why.** To run the sales assistant for your company, to enforce your plan's limits, and to bill your company.
- **Where it's kept.** Neon Postgres for business records, Cloudflare D1 for sign-in data, Cloudflare Durable Objects for counters. Each company's data is separated by a company ID and row-level security.
- **How long.** While the company is a customer, and as the company's contract says after that. [To decide.]
- **Who we share it with.** Cloudflare (hosting), Neon (database), Stripe (payments), and the AI clients your company connects (Claude, ChatGPT), which see the results of the tools you call.
- **Your choices.** Ask an admin to remove a member. Ask us to delete your company's data. [Contact address to add.]

## 4. Terms (draft)

Placeholder only. A lawyer must write the terms before any customer pays. Cover: who the service is for (companies), the plan limits, payment through Stripe, cancellation, and liability.

## 5. Test account for reviewers

- Make a separate test company on the **Free** plan with one admin and one member. Keep its password in a password manager, not in this repo.
- Put a short list of sample questions for reviewers in the submission form, such as "What were our sales last month?" and "Show me the plan".
- Make the reviewer company's data bootcamp-only: it must not be a real customer's data.
- The reviewer's plan must show a limit reached in the demo, so the reviewer can see the message.

## 6. What's still missing before a submission

1. Measure the plan card against the 500px height and the contrast rule, in both themes and both clients.
2. Move Stripe from the 7-day test sandbox to a real account. Stripe doesn't offer accounts in Pakistan, so this needs a decision first.
3. Write the real privacy policy and terms, with a contact address.
4. Retake 3 to 5 screenshots, 1000px wide or more, without the prompt in frame.
5. Write a public documentation page, and make an icon.
6. For ChatGPT: a second deployment with `LISTING_MODE` set to `chatgpt`, the domain check, the eight test cases and the video.
7. Make the reviewers' test company.

## References

- [Claude: submitting to the Connectors Directory](https://claude.com/docs/connectors/building/submission)
- [Claude: review criteria](https://claude.com/docs/connectors/building/review-criteria)
- [OpenAI: plugin guidelines, commerce and monetization](https://developers.openai.com/plugins/plugin-guidelines#commerce-and-monetization)
- [OpenAI: upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission)
