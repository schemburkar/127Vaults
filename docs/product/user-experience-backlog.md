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

## Continuity and recovery

The first pass above focuses on finding the right item or record. These additional scenarios address what happens next, especially when a user is changing devices or needs to recover access. The existing sync status, backup receipts and portal records provide the evidence. Avoid implying that any automated check proves an offline unlock or restore will succeed.

- [ ] D11 Open an offline preparation review even when the sync queue is empty. Show the oldest verified sync, unsent work, conflicts and next steps, including a manual offline test.
- [ ] C11 Read the equivalent redacted offline preparation report as text or JSON without starting a network sync or listing any vault names.
- [ ] E11 Explain stale or unverified local source data beside the account chooser and suggest how to refresh it before filling.
- [ ] S11 Separate backup and rehearsal history in local Server Admin with dates, evidence limits and a prioritized next action.
- [ ] W11 Choose a symptom in the FAQ to get a short recovery path and direct links to relevant answers, without entering private details.
- [ ] M11 Review upcoming terms together on Overview and open the correct subscription directly, distinguishing cancellation from normal period end.
- [ ] A11 Review what each delivery queue means and its safe next step before opening a customer record. Make simulation status explicit.

## Guided follow-through

These additions give users a way to complete the review, retain a reminder privately or make a choice when several entries look alike.

- [ ] D12 Prioritize password health by affected account, vault and issue severity. Show all affected fields for one item together, keep the existing opt-in breach lookup and avoid copying passwords into review state.
- [ ] C12 Produce an aggregate index review with repeated-title groups, missing websites, site coverage and type totals without printing titles, usernames, vault identifiers or passwords.
- [ ] E12 Distinguish otherwise identical site accounts by source-local vault and entry labels. Keep all credential requests tied to the original item and current origin.
- [ ] S12 Offer a printable, redacted recovery checklist linked to the two most recent verification records. Omit server addresses, usernames, file paths, installation identifiers and keys.
- [ ] W12 Build a printable travel or device-switch checklist with optional, local-only progress. No credentials or server addresses are requested or saved.
- [ ] M12 Save a private calendar reminder for an upcoming term, with no customer, server or payment details embedded and no calendar service connection.
- [ ] A12 Show the age of each request and a read-only summary of outstanding customer follow-ups, with one-click navigation into the relevant queue. Keep simulations and development records distinct.

## Safer everyday actions

- [ ] D13 Guard an unsaved edit when a search action starts another item. Cancelling keeps the draft, and continuing through the existing new-item flow opens one fresh editor.
- [ ] C13 Offer a selection-code-only item list for shared terminals with no plaintext title or website columns. Reject malformed labels instead of printing untrusted data.
- [ ] E13 Cancel a multi-form fill choice, restore keyboard focus and invalidate a previous choice when the selected account or source changes.
- [ ] S13 Let a server operator save an allowlisted diagnostic summary for support without including usernames, addresses, keys, installation IDs or raw errors.
- [ ] W13 Warn locally before a support message can include a recognizable invitation, one-time code, private key or explicit password assignment. Keep the message editable without echoing the sensitive value.
- [ ] M13 Show email code lifetime for both sign-in and signup, support safe paste of a formatted six-digit code and provide a clear route back to request a fresh one. Never auto-submit.
- [ ] A13 Provide an aggregate follow-up handoff with queue totals and age buckets. Omit customer identities, message text, order IDs and raw delivery logs.

## Pause checkpoint ? 12 December 2026, 22:39 IST

Paused at the user's request. About 43 minutes of implementation elapsed since 21:55 IST. Allow another 47 minutes of active implementation before local verification under the original timing instruction. Time spent paused does not count. All entries remain unchecked. The public page generator was used for authoring. No tests, builds, format checks, release checks or deployments ran.

| Scope | Initial implementation, awaiting verification | Commit |
| --- | --- | --- |
| Desktop and shared Password Health | D01-D13 | 4dc6095 |
| CLI and local agent | C01-C13 | 57f78fe |
| Extension | E01-E13 | 03540f3 |
| Server and maintenance | S01-S13 | 80ec0f9 |
| Public site | W01-W13 | 674d847 |
| Manage | M01-M13 | 3d93e21 |
| Admin | A01-A12 | 57bc399 |
| Local browser scenarios | Desktop and portal entry points | 00ca1e2 |

Resume with A13, then add coverage for M13 timer cleanup, paste rejection and both access modes using mocked responses. Complete keyboard, lock and stale-data handling and address any remaining acceptance gaps. Review the new CLI status response bound, extension stale choices, diagnostic allowlists and receipt handling. Keep production email and external services out of tests.

After the timing gate, format touched Rust sources and run the scripted CLI gate with a local receipt. Run the desktop, shared UI, extension, server, maintenance, site and affected web checks. Include the new test:desktop:experience and test:sites:experience scripts and extension test:popup. Review dev.ps1, scripts/dev.mjs, the site and release workflow commands, asset staging and receipts. Use local tests and static checks only. Fix failures, record evidence per item and commit on main without pushing.

## Stabilization checkpoint for 0.1.30

The stabilization pass covers the sprint through `b20037c`. Run
`pnpm test:experience` to check the Desktop workspace, extension popup, public
FAQ and support, Manage and Global Admin together in isolated browsers. The
Manage scenarios exercise both email access modes with mocked responses.
Use the workspace, Rust, CLI and separated-site checks for the shared contracts,
native code, maintenance receipts and deployment asset staging.

A13 remains backlog work. Browser scenarios use synthetic data and mocked
connectors. The separate installed Web PWA smoke still uses a classical-only
device fixture. The current client rejects that fixture at sign-in, so the
scenario needs PQ device enrollment and proof before it can verify the offline
workflow. The isolated HTTPS/PostgreSQL transport scenario separately verifies
that the real installed Edge PWA can enroll a PQ device, sign in, lock and
unlock again. The coordinated installer and package build, packaged upgrade
and restore, and exact-source CodeQL review remain release gates.
