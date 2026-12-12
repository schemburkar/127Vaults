# 127 Vaults user experience backlog · 12 December 2026

This queue supplements the component trackers. Within each section the first five items take priority. Each line describes an observable outcome. Unchecked means pending verification. Keep searches local and ephemeral. Never expand access to satisfy a filter.

## Desktop

The workspace in apps/desktop/src/app.tsx searches one title and website substring, orders by title and limits type filtering to wide grids. People with multiple vaults need to distinguish similar entries before opening one.

- [ ] D01 Find entries using words split between title and website in either order.
- [ ] D02 Narrow results by vault name without leaving the combined view.
- [ ] D03 Match a specific website host without matching lookalikes in paths or titles.
- [ ] D04 Restrict a query to title when a common domain overwhelms results.
- [ ] D05 Find logins missing a website for autofill cleanup.
- [ ] D06 Group entries by website to compare accounts.
- [ ] D07 Surface favorites first while retaining other results.
- [ ] D08 Filter by type in compact list mode.
- [ ] D09 Identify repeated titles across visible vaults for manual review.
- [ ] D10 Recover from over-filtering with one reset that keeps the current vault.

## CLI

The item list in apps/cli/src/lib.rs already supports favorites, type, vault and substring filters. Terminal users need repeatable inventory views without dumping the whole index into other tools.

- [ ] C01 Count matching entries without printing names.
- [ ] C02 Cap output for a short preview.
- [ ] C03 Skip a specified number of matches for subsequent pages.
- [ ] C04 Sort titles case-insensitively for review.
- [ ] C05 Group by website for account cleanup.
- [ ] C06 Select an exact host without accepting URL substrings.
- [ ] C07 Report logins missing websites.
- [ ] C08 Locate repeated titles after applying the requested scope.
- [ ] C09 Match only titles to avoid noisy website matches.
- [ ] C10 Require multiple independent search terms across index fields.

## Extension

apps/extension/src/popup.mjs filters eligible logins and saved passkeys by contiguous text. Users need to choose the right account quickly without changing origin or fill rules.

- [ ] E01 Match words across account and title in either order.
- [ ] E02 Search passkeys by vault name.
- [ ] E03 Narrow by username to distinguish personal and work accounts.
- [ ] E04 Show passwords alone when a service offers both methods.
- [ ] E05 Isolate passkeys waiting to sync.
- [ ] E06 Distinguish an empty search from no eligible credentials and offer recovery.
- [ ] E07 Show separate result totals before scrolling.
- [ ] E08 Sort by account name for sites with many logins.
- [ ] E09 Reach the first result by keyboard without triggering fill.
- [ ] E10 Clear all restrictions and return focus to search in one action.

## Server

apps/server/src/admin/backup-status.mjs reports receipt timestamps and a single overall state. Households need actionable backup and recovery guidance from their private server. Use existing authorized status output. Receipts cannot prove file availability.

- [ ] S01 Keep a failed restore warning visible after a newer backup.
- [ ] S02 Clear an obsolete restore failure when a newer rehearsal succeeds.
- [ ] S03 Explain backup failure separately from rehearsal failure.
- [ ] S04 Show elapsed backup age without manual timestamp arithmetic.
- [ ] S05 Flag a week without a recorded backup as a review prompt.
- [ ] S06 Identify installations with no successful rehearsal on record.
- [ ] S07 Call out a rehearsal predating the latest backup.
- [ ] S08 Flag a rehearsal that tested a different schema version.
- [ ] S09 Surface rehearsals older than 30 days for review.
- [ ] S10 Explain how to recover when maintenance reports success but the corresponding verified receipt is absent.

## Public website

public-website/faq.html presents twelve static answers. First-time visitors need to find setup help and understand which actions belong on their own server.

- [ ] W01 Search questions and answers locally by multiple terms.
- [ ] W02 Browse by topic including offline use and security.
- [ ] W03 Share a stable link directly to one answer.
- [ ] W04 Offer support and a reset when no answers match.
- [ ] W05 Explain where to sign in for billing versus vault access.
- [ ] W06 Guide someone moving to a new device before they retire the old one.
- [ ] W07 Give a lost-device response checklist.
- [ ] W08 Explain why an extension might offer no login.
- [ ] W09 Explain how to prepare for travel without connectivity.
- [ ] W10 Guide a user through collecting safe support details without credentials.

## Manage

customer-website/portal.html separates email, invitation, passkey and order flows. Customers need help recovering sign-in and finding the right entitlement.

- [ ] M01 Help a returning user choose server access versus Manage sign-in.
- [ ] M02 Provide missing-code troubleshooting beside verification.
- [ ] M03 Explain how to proceed when a passkey is unavailable.
- [ ] M04 Help invitation recipients handle expired or replaced links safely.
- [ ] M05 Search orders by visible plan and reference.
- [ ] M06 Narrow orders by current status.
- [ ] M07 Put soonest expirations first with undated records last.
- [ ] M08 Highlight upcoming expiry within 30 days with a clear date.
- [ ] M09 Explain how to use a manual license download on an existing server.
- [ ] M10 Provide a safe support handoff for a missing order or payment.

## Admin

admin-website/access-desk.mjs already confirms recipient and email effects. Improve customer response times by surfacing requests needing human attention without automatically contacting anyone.

- [ ] A01 Isolate bounced invitations for address follow-up.
- [ ] A02 Find uncertain deliveries requiring review before resend.
- [ ] A03 Group requests needing manual delivery.
- [ ] A04 Surface expired invitations for replacement review.
- [ ] A05 Identify pending requests waiting at least two days.
- [ ] A06 Review requests in oldest-first order within a queue.
- [ ] A07 Look up an exact customer email without partial matches.
- [ ] A08 Separate development requests from customer cases.
- [ ] A09 Show queue counts so staff can prioritize affected customers.
- [ ] A10 Recover from an empty filtered queue without refreshing or changing a request.
