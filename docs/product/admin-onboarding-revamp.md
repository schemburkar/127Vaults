# Admin and onboarding revamp

Cloud branch `admin-onboarding-revamp` starts at pushed main
`b2ec13c74e8b119191cb7cd710c2ac5e91af8966`.

## Prioritized backlog

1. [x] Access Requests chronology and journey. D1 receipt time is authoritative
   and is returned as ISO text when valid. The older Node intake also uses ISO
   text. The grid accepts Unix milliseconds, numeric millisecond strings, and
   ISO date-times with timezone information. Missing and malformed values sort
   after known instants in both directions. The drawer distinguishes the access
   invitation, installer setup link, issuer activation, expiry, and replacement.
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
5. [x] Verify with disposable fixtures, responsive browser checks, and targeted
   regressions. Record limitations and prepare a local transfer artifact.

## Evidence boundaries

Installation start is unreported by the global flow. The journey uses recorded
milestones, the latest recorded invitation and installer link issuance, and
retirement/replacement history. Older links with only existence evidence show
an unavailable issuance time. Generated links and downloads establish access
to setup materials. Issuer activation establishes a license binding. Local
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

## Usability findings

- The order’s Replace server link used to land on Downloads while the recovery
  action was inside the manual disclosure. The direct link now focuses the
  confirmation. Recovery of the original database and identity has its own
  instructions.
- The guide previously led with Node.js and Compose. It now names the host
  package, setup link, native owner creation, and second-device approval in
  installer order. Browser trust and the older advanced links remain reachable.
  Downloads now reads the current installer link once when opening the page.
- Global Admin’s mobile header overflowed when displaying device recovery
  controls. The header wraps, the table scrolls within a named keyboard-focusable
  region, and row identity text uses sufficient contrast. The request drawer
  restores focus to its opener when dismissed.
- Existing installer packages control the actual OS and architecture options.
  The guide describes the Windows and Linux x64 routes and points to the
  experimental Intel Mac instructions when that build is offered.

## Reproduce verification

Install JS dependencies with the frozen pnpm lockfile. Generate the local WASM
fixture with the repository-pinned Rust toolchain and wasm-bindgen CLI.

```sh
node scripts/build-fixture.mjs
node scripts/sites/check.mjs
node scripts/billing-check.mjs
node scripts/admin-directory-smoke.mjs --docker
node scripts/admin-directory-smoke.mjs --docker --management --browser
node apps/server/scripts/admin-browser-smoke.mjs
node scripts/sites/admin-onboarding-browser.mjs
node scripts/sites/pqc-browser.mjs --chromium --no-receipt
node --test scripts/dev-launcher.test.mjs scripts/mvp-startup.test.mjs scripts/release/package.test.mjs
```

Set `VAULTS_PLAYWRIGHT_MODULE` and `VAULTS_BROWSER_EXECUTABLE` to your locally
installed Playwright module and Chromium executable as needed. Cloud used
`/tmp/vaults-browser/node_modules/playwright-core` and `/usr/bin/chromium`.
Use a writable `XDG_CONFIG_HOME` for the local Wrangler dry run. The billing
and site runners leave their receipts under `.cloudflare-deploy/billing/`
and `.tools/site-checks/`.

The Cloudflare test cases cover canonical receipt times, trial signup and
activation, current and pinned-preview issuers, a settled zero-cost purchase
before activation, retirement, and setup-link authority. The PostgreSQL tests
exercise the real local directory and management operations. Targeted API
tests cover owner bootstrap, sign-in, and device enrollment. The real staged
Admin browser sign-in used disposable operator credentials and verified a
D1-backed request. The Manage authentication browser used local capture and a
disposable WebAuthn authenticator. Layout tests used Chromium at 1440, 390, and
320 pixels. Targeted axe checks covered Access Requests and Subscriptions
tables, the installer guide, and the replacement form.

Reviewed the Node and PowerShell launchers and both publication workflows.
Node launcher and packaging tests passed. The Windows PowerShell launcher
test requires a Windows host. Cloud ran the non-Desktop workspace checks and
contract check. The full workspace check reached the Desktop native build and
stopped because Cloud lacks GLib/GTK/WebKitGTK development libraries. Physical
Windows, Linux, and Intel Mac installer runs, OS root trust changes, native
Desktop owner onboarding, and real provider services remain outside the
verified set. Review the branch locally and run packaged OS checks before
a release.

## Follow-up backlog

1. [x] Manage next steps. Distinguish download access, license binding, and
   operation in Downloads and setup. On retirement, clear the old grant and
   move focus to the supported fresh-install or manual path. Keep a route to
   manual license and renewal downloads after activation.
2. [x] Operator next steps. Lead the request drawer to the relevant existing
   action for review, invitation, verified rollover, replacement, or local
   verification. Keep action permissions and confirmation in the existing desk.
3. [x] Try the repository's Linux native dependencies in a disposable container.
   Keep signed Windows and Mac acceptance separate. Transfer a verified bundle
   through the supported attachment mechanism.

### Follow-up verification

The Manage overview uses the current access record to choose its setup action.
Downloads and setup uses the available package platforms and displays a next
step for fresh access, a verified binding, conversion, retirement, and expiry.
After retirement, it discards the old displayed grant, disregards earlier
in-flight reads, and focuses the installer or manual setup heading. The customer
still generates the fresh link. A retired conversion can use the installer or
enter the new installation ID manually. The manual license and renewal files
are visible from the bound installation's recovery section.

Global Admin suggests an existing desk action where the evidence supports one.
The same desk handler and confirmation own approval, replacement, and rollover.
The revocation button requires an available signed revocation on current
Worker responses. Local Server Admin uses the existing license, owner, email
configuration and seat counts to show which prerequisite the operator should
check before enrolling people.

The Chromium run exercised fresh setup and the full replacement confirmation
and setup-link transition against synthetic browser responses at 1440, 390 and
320 pixels. Cloudflare integration verified actual retirement authorization,
old grant invalidation, preview rollover, fresh activation, and the difference
between a signed revocation and a retired preview binding. A targeted fixture
covers the conversion-to-manual transition and an in-flight old-link read.
Server Admin's browser fixture covers available, fully reserved, and
unavailable license or seat evidence through the real local handler.

The Linux dependency retry used Ubuntu 24.04 in a disposable Docker container,
the native dependency list from `.github/workflows/desktop.yml`, the pinned
Rust 1.98.1 toolchain, and the checked workspace's generated Desktop frontend.
The native check passed with `cargo check --locked --manifest-path
apps/desktop/src-tauri/Cargo.toml`. Signed Windows and Mac acceptance, OS trust
prompts, and native first-owner setup on a real installation are separate
from this Linux compile check.

The Git bundle is incremental from pushed main. In a Git checkout containing
the recorded base, verify and import the extracted bundle with these commands.

```sh
git bundle verify 127Vaults-admin-onboarding.bundle
git fetch ./127Vaults-admin-onboarding.bundle \
  refs/heads/admin-onboarding-revamp:refs/heads/admin-onboarding-revamp
```

## Attention and recovery backlog

1. [x] Give Access Requests, Licenses, and Subscriptions a counted,
   searchable follow-up filter over their authorized records. Keep billing,
   verified rollover, an unverified binding, missing evidence, and a confirmed
   absence of activation distinct.
2. [x] Make recovery guidance reachable when Manage downloads are unavailable.
   Route self-hosted license and enrollment follow-ups to the relevant local
   panels.
3. [x] Verify mixed synthetic records across paging and viewport widths,
   then attach the verified branch bundle.

### Attention and recovery verification

The Follow-up selector uses existing request, billing and issuer evidence. Its
counts cover the selected tab before search, and a customer can match several
reasons. Needs attention excludes records whose only reason is awaiting
activation. Licenses includes recorded and retired bindings, including a prior
binding whose current details are unavailable. The Current view requires a
verified binding with a future expiry. Subscriptions keeps a separate billing
view and can find an unactivated purchase through Awaiting activation.

For a Manage record with known installation history and unavailable downloads,
the account and access details lead to the recovery guide. A blocked downloads
page links back to Manage and to that guide. Local Server Admin takes the
operator to the relevant license or enrollment email panel. The APIs,
authorization and confirmations are unchanged.

The browser fixtures exercised the filter at 1440, 390 and 320 pixels and
paged through 15 unverified bindings. They verified search and filter resets,
retired records, confirmed no activation, unavailable details, and the
recovery route for unavailable downloads. The local admin browser fixture
verified that license guidance focuses the license panel. Targeted axe checks
passed for Access Requests and Subscriptions tables and both onboarding panels.

The branch retains the passing native Linux Desktop compile check from the
previous slice. Signed Windows and Mac packages, OS trust prompts, and
first-owner enrollment on a real installation still require platform
acceptance. No further actionable Cloud backlog is identified for this slice.

## Connected setup verification

- [x] Complete a synthetic request in Global Admin and generate its setup link
  in authenticated Manage. Read and verify the fixture installer download
  through that grant. Transfer the resulting signed license to a disposable
  Linux server provisioned with the same installation ID.
- [x] Compare Global Admin and local Server Admin while the license is bound
  and the first owner is pending, then enroll and authenticate the owner using
  the existing OPAQUE acceptance client. Verify the local owner, active device
  registration and seat usage. Refresh Manage after activation to see the
  updated binding.
- [x] Retire the old binding from Manage, reject its stale setup grant, and
  activate a second disposable installation through a new grant. Verify the
  original expiry, both Global Admin binding states and the clean replacement's
  local owner readiness. The old local server still reads its existing license.
- [x] Settle a different Personal checkout at zero cost through the intercepted
  provider and real billing reconciliation. Leave it unactivated and confirm
  it appears under Awaiting activation with zero rollover eligibility.

Run the connected scenario after preparing the pinned WASM fixture. Use
`VAULTS_PLAYWRIGHT_MODULE` and `VAULTS_BROWSER_EXECUTABLE` as described above.

```sh
docker pull postgres:17-bookworm
node scripts/admin-directory-smoke.mjs --docker --onboarding
```

The runner uses actual staged Admin and Manage pages, local workerd, disposable
PostgreSQL databases, and the source server's provisioning and HTTPS entry
points. Mail is captured locally. The in-memory coupon provider intercepts
every payment request. The harness pins only its own ephemeral TLS certificates
in Chromium. It verifies the license files issued by that run and authenticates
through the real onboarding and device-protection endpoints.

Manage now has a manual **Refresh license status** action for installations
activated outside the browser. It reads the existing authorized record and
updates the binding and next step. A binding transition discards the displayed
setup grant before checking the current one. No status polling or operating
state is inferred by Manage.

### Remaining verification

- **Cloud**. The installer asset used here is a fixture download. The harness
  exercises its versioned API requests and uses the returned license in the
  source server. Packaged Linux acceptance remains open. The extracted release
  smoke requires a matching server archive, fixture issuer input, and its
  Podman and Compose toolchain. This Cloud workspace has Docker and Compose,
  and no release archive or Podman binary was available for that workflow.
  Installation of packaged renewal settings and their online refresh were
  outside this connected scenario.
- **Real platforms**. Signed Windows and Mac installers, native Desktop
  first-owner UX, and platform trust prompts still require acceptance on real
  target machines. The source-server run and previous native Linux compile
  check cover the Cloud stages described above.

## Manage follow-up

- [x] Overview prioritizes a setup-ready unbound request. The reference identifies
  the selected record. Refresh activation status reloads the same account view.
  The download action opens the authorized OS chooser. A binding offers Desktop
  and connection-file guidance. Only the local server can establish owner readiness.
- [x] Account recovery leads to the existing protected browser settings. A lost
  server has a distinct replacement link and retains its retirement confirmation.
- [x] The subscription drawer reads billing and license issuance through the existing
  order endpoint. The period comes from paidThrough, cancellation from
  cancelAtPeriodEnd, and activation and license expiry from the account record.
  No guaranteed future charge date is exposed. A failed detail read retains the
  account evidence and hides billing controls.

Run the following with the Playwright and Chromium settings above. Optionally set
MANAGE_SCREENSHOTS to an existing private directory for synthetic captures.

```sh
node scripts/sites/manage-resume-browser.mjs
node scripts/sites/admin-onboarding-browser.mjs
node scripts/sites/check.mjs
```

Chromium passed at 1440, 390 and 320 pixels with fictional account responses,
including zero-cost access, cancellation scheduled, unavailable billing, replacement,
refresh to a bound installation, focus return, Escape, and cancellation dismissal.
The review server supplies a local session. Provider transactions and native OS
acceptance remain outside this browser run.
