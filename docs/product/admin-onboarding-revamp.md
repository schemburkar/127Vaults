# Admin and onboarding revamp

Cloud branch `admin-onboarding-revamp` starts at pushed main
`b2ec13c74e8b119191cb7cd710c2ac5e91af8966`.

## Prioritized backlog

1. [x] Access Requests chronology and journey. The Cloud Worker currently returns
   the optional encrypted contact's timestamp, even though D1 stores the canonical
   receipt time. The Node intake stores ISO text. Sort by parsed instants and keep
   unknown times explicit. Expose lifecycle metadata through the authorized list
   response and show it in the drawer. Invitation and installer link generation
   are distinct, and activation is an issuer-side binding.
2. [x] Subscriptions. Dodo billing and paid-through are separate from installation
   binding and issuer verification. Surface the existing preview eligibility
   decision and use the guarded request drawer for actions. Treat incomplete or
   contradictory records conservatively.
3. [x] Server Admin. Trace authenticated local health, license enforcement, seat
   usage, account directory and device queries. Present separate setup and
   readiness signals with local actions and clear fallbacks.
4. [x] Manage. Put installer onboarding first, retain manual step links, explain
   browser trust and recovery, and make the existing replacement confirmation
   reachable from the account page.
5. [ ] Verify with disposable fixtures, responsive browser checks, and targeted
   regressions. Record limitations and prepare a local transfer artifact.

## Evidence boundaries

The global list has no installation-start receipt or proof that a server is
currently running. Downloads and link issuance provide no such evidence. Local
Server Admin observes its own API and database and keeps device evidence local.

Access Requests verification passed for the timestamp and journey unit cases and
both Cloudflare request→activation integration fixtures. No installer-start
event is emitted by these flows. Older saved links may have no issuance time.

Subscriptions verification passed for current issuer, pinned preview rollover, and
settled zero-cost purchase before activation. The list exposes verification
outcomes and binding evidence. The existing Access Requests flow owns the
rollover confirmation and rechecks the binding before changing it.

Server Admin uses the authenticated local overview and directory endpoints.
The installation singleton proves local identity, the license loader verifies the
installed license and reports effective access, and SQL account and device rows
show enrollment. Active device registrations do not measure concurrent
connections. Seat use is scoped to the installation and can be unavailable even
when the signed license is readable. Chromium passed the real admin handler's
synthetic browser harness at 1440, 390 and 320 pixels.

The public and Manage Setup Guide share the same source. It now opens on the
installer steps, with the seven manual steps behind a disclosure. Existing
manual deep links open their containing step. Manage stages account links as
same-origin. The replacement entry point selects and focuses the existing
recovery form with its required acknowledgement. The action still uses the
same authenticated endpoint and the current installation identity.
