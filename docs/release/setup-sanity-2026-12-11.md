# Installer, activation and portal sanity checks — 2026-12-11

## Scope and source

Worked in the normal LEGION5P checkout on local main. The checkout started clean;
compared the committed baseline with released v0.1.28. Verification was scoped to
high-level sanity and relevant regressions, not a comprehensive acceptance/audit run.
Nothing was pushed, published or deployed. Existing Mac installations, volumes,
identities and running services were preserved. No production email was sent.

Source commits:

- 98df779: regular portal sign-in, explicit legacy passkeys and one-confirmation preview rollover.
- d5b8fef: separate fresh installation state, validation networking/retry and native owner creation.
- 00519cd: compatibility error guidance and protected approval output.
- a75c349: consistent native setup guidance and active setup pointer.
- 3ec4c8a: resumable encrypted native owner setup journal.
- 7ef1286: local Admin validation diagnostics.

## Portal sanity checks

Actual Edge UI against local workerd/disposable D1 and locally captured mail passed:
automatic PQ enrollment without a recovery acknowledgement, repeat sign-in, optional
recovery-code saving, a second browser signing in without a recovery code while the
first stays enrolled, and legacy WebAuthn passkey creation followed by passkey sign-in
using a disposable virtual authenticator. No real provider or customer account was used.
PQ registration stays the default; the explicit legacy option offers ES256/RS256.
The retained legacy credential signature, origin, RP ID, user verification, challenge,
browser binding and counter are still checked by the existing maintained verifier.

The default browser enrollment policy now trusts recent primary authentication plus
proof of possession of the new PQ browser key. This is a deliberate policy change:
the automatic PQ proof is not an independent second factor. Saving a recovery code
is optional. An operator can explicitly choose sites.requireTrustedDevice=true;
strict enrollment requires recovery or one-use approval by an existing trusted device.
Tests verify runner PQ approval, exact target-key binding, one-use grants and retained
runner access. Existing recovery still revokes prior devices only when explicitly used.

Rollover tests pass for verified old licenses, malformed requests, duplicate
confirmation, fresh replacement activation, original expiry/seat preservation and an
unactivated zero-cost purchase. Old setup and download grants are invalidated. No old
issuer private key is used in the Worker. Binding retirement does not revoke an
offline server; offline signed revocation remains separate.

## Installer and activation sanity checks

Windows installer tests passed: 4 library, 44 installer, 2 executable; one existing
platform-specific test ignored. Native owner candidate round-trip and pending-input
bounds tests passed. The candidate uses the existing OPAQUE, root wrapping/directory,
activation signature and pinned native transport helpers. Desktop TypeScript and Rust
compile checks and installer/CLI/Desktop Clippy passed. Earlier CLI library sanity
run passed 149 tests with 5 ignored; later owner-journal changes were checked with
the two focused owner tests and Clippy rather than repeating that broader suite.

Targeted license, bootstrap, local Admin and workflow regressions passed. Initial
validation failures stay read-only, expose only fixed diagnostic codes and retry
after one minute. Host-local owner bootstrap can explicitly retry; no new invitation
or credentials are needed. Successful validation keeps the existing seven-day check
and thirty-day signed offline limit. Revocation and clock safeguards remain enforced.

Fresh grants are checked before old local state. A separate setup directory, identity
and Compose volumes preserve stopped old state; active setup selection is remembered
for ordinary server commands. The stopped-old-state path was checked by a native
state-selection regression. A running published old server is not adopted for an
unbound fresh link and produces the project/path/explicit-stop guidance. No old server
was stopped to reproduce that branch live.

Both publication workflows and dev.ps1/scripts/dev.mjs were reviewed. Their command
interfaces remain unchanged. The sites config explicitly renders the optional strict
browser policy. PowerShell/JavaScript entry-point syntax, launcher/workflow tests,
site separation checks and security inventory passed. No workflow was dispatched.
Production crypto remains in the configured CodeQL language coverage; exact new-commit
CodeQL results are not available because no source was pushed or release published.

## Intel Mac and Docker Desktop checks

SSH used the existing 127vaults_mac_build key with sharayu@192.168.68.63. The running
0.1.28 installation ending 7a96 had no owner, a read-only Personal license and trusted
clock. Its actual first validation request failed with EAI_AGAIN resolving
manage.127vaults.com. Its server was attached only to Docker's internal backend.

A disposable, read-only container using the exact same server image and machine
credential, with outbound networking enabled, received HTTP 200 from live Manage and
verified the signed license-validation envelope. Credentials and response envelopes
were not printed; the response was not persisted into the running installation.
This isolates the failure to missing outbound networking rather than an invalid
purchase or signature. The live installation's network/state were not modified.

Docker Compose rendered the changed configuration successfully on the Mac: server
on backend+egress with no published ports; database only on internal backend; relay
retains the existing LAN publication. Listener addresses and PQ TLS were not weakened.

The established experimental-mac.mjs workflow built a private Intel installer package
from 3ec4c8a4601e2ecd35cc69e95d52859156173d5a, internally labelled 0.1.29. This is not a
published/coordinated release. Its built-in native tests passed (4 library, 41 installer,
2 executable; 1 ignored), as did Clippy and package startup/version gates. Verified
release manifest and SHA256SUMS, extracted the archive and ran --version, --discover
and server status --plan. Discovery correctly identified the running Docker project;
the read-only preview showed the separate old saved default bundle. All three existing
containers remained healthy. This is not evidence of successful owner or vault use.

Archive SHA-256: cf3494d905ddf68a5476f3c8e6853cf171913caeab03b234e9d32f576f35b6c8.
Private Mac output: /Users/sharayu/127vaults-sanity-20261211-final-packages/installer/0.1.29/macos-x64.
Local receipts: C:/Projects/127Vaults/.tools/verification/setup-2026-12-11/.
The Mac manifest/checksum copies and sanitized validation trace are retained there.
The browser receipt is docs/security/pqc-browser-edge-verification.json.

## Unverified and approval-dependent work

The full packaged Mac fresh-link → active server → native first owner → Desktop
connect → encrypted item create/sync/read path has not been run. Neither an updated
Mac Desktop package nor coordinated server/catalogue packages were deployed. The
running-port-conflict path was inspected/discovered, but not driven with a fresh live
Manage setup grant; the stopped-old-server path was checked locally without stopping
an existing installation. No clean-Mac reset, browser compatibility matrix, real
customer email, Windows/Linux package rollout or full security audit was performed.

Native owner setup has a bounded encrypted/public journal to retain device identity
and retry after rejected/lost responses. It checks a normal online login to recognize
an already committed owner. Its cryptographic round-trip/input checks passed, but the
lost-response recovery and OS-keychain behavior still need packaged Mac acceptance.
Standalone Mac CLI packages are not provided; native Desktop has its own owner form.
Browsers without ML-DSA-65 certificate support remain unsupported on the default private
vault and local Admin endpoint. CA import cannot add support and no weak TLS fallback
was introduced. Mac guidance uses checksum verification and file-specific quarantine
removal, not blanket Gatekeeper changes.

The original prompt requires approval before pushing, publishing, deploying or retiring
another installation. A coordinated rollout and a disposable Mac acceptance run after
it are the remaining production-dependent steps. Do not report this as full customer
journey acceptance or publication success. Follow the established release workflow
handoff and exact-source CodeQL gates if publication is approved.
