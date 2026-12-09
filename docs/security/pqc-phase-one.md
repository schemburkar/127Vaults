# Post-quantum readiness evidence (internal)

Current peer-bootstrap policy and the separate independent authentication review
are recorded in [peer trust and review](peer-trust-and-authentication-review.md).
The [path inventory](pqc-path-inventory.json) separates implemented paths from
exclusions. Historical first-observation peer acceptance below is superseded;
historical test results do not certify the new peer-anchor workflow.

| Boundary | Current evidence | Acceptance gate |
| --- | --- | --- |
| Vault content and recovery | crates/crypto/src/ecf1.rs and private_vault.rs implement Argon2id and XChaCha20-Poly1305. ADR 0014 describes the password and per-user account secret unlocking the wrapped random root, which protects vault keys. ADR 0003 covers enrollment and recovery. scripts/ops/backup-envelope.mjs protects database backup envelopes with AES-256-GCM. | Retain symmetric encryption. Exercise old root unwrap, vault-key unwrap, recovery kit and identity/backup restore before a format change. |
| Vault authentication and signing | crates/crypto/src/opaque.rs uses Ristretto255 OPAQUE. apps/server/src/main.mjs and packages/sync bind devices and checkpoints to classical signatures. | OPAQUE needs an independently reviewed migration. Device, enrollment and offline sync need versioned trust, authenticated rotation and downgrade refusal. |
| Self-hosted HTTPS | apps/server/src/main.mjs serves TLS 1.2–1.3 behind relay ingress. Browser trust and native reqwest configuration are separate client dependencies. | A fresh instance must return the protected route's credential-free rejection, with trusted endpoint identity and observed TLS group. Record classical compatibility independently. |
| Public, Manage and Admin HTTPS | Parent-reported TLS 1.3 observations for 127vaults.com, manage.127vaults.com and admin.127vaults.com selected X25519MLKEM768 with classical ECDSA certificates. | Edge key agreement covers the measured connection. Certificate signatures, origin transport and application authentication require separate evidence. |
| Manage and Admin stored records | apps/public-intake/cloudflare/crypto.mjs implements symmetric Web Crypto record encryption. | Retain AES-256-GCM. Independently test wrapping-key custody, rotation and restore. |
| Manage authentication | apps/public-intake/cloudflare/customer-passkeys.mjs supports ES256 and RS256. | Preserve enrolled passkeys. Future signature support requires browsers and authenticators as well as a compatible verifier. |
| Admin authentication | apps/public-intake/cloudflare/cloud-admin.mjs checks an operator credential/session and optionally an upstream RS256 Access token. | Validate operator-session lifecycle separately from upstream identity-provider token and certificate support. |
| First-party issuer | apps/public-intake/cloudflare/crypto.mjs supports legacy Ed25519 and opt-in ML-DSA-65 JWS. license-validation.mjs and scripts/ops/issue-{self-hosted-license,license-revocation}.mjs identify the three purposes. | Keep each installation on one locally pinned suite; provision trust through the operator before changing suites. Preserve offline expiry and sequence rollback checks. |

[NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) defines ML-DSA. [Cloudflare Workers changelog](https://developers.cloudflare.com/changelog/post/2026-09-28-webcrypto-modern-algorithms/) dates its opt-in Web Crypto support to October 1, 2026 and specifies the webcrypto_modern_algorithms compatibility flag. The production compatibility date is set by scripts/cloudflare/config.mjs. All measurements below are local fixture results unless attributed to the parent.

## Local measurements on 2026-12-03

Run from the checkout root with installed repository dependencies and the generated server OPAQUE bridge. The transport check needs Podman with the existing postgres:17-bookworm image, the locked Cargo dependencies, and OpenSSL on PATH or OPENSSL_BIN pointing to its executable.

```sh
node tests/internal/server/pqc-transport.mjs
node tests/internal/licensing/pqc-issuer.mjs
```

The transport fixture starts the actual server entry point against a fresh PostgreSQL database. It generates a one-day EC fixture CA and leaf certificate, binds to loopback and requests GET /api/v1/vaults without credentials. Each successful request returned 401 authentication_required. Supplying an empty CA list to the reference client failed certificate verification. The selected key shares came from the disposable server's TLS ServerHello.

| Client or purpose | Observed result |
| --- | --- |
| Node 24.20.0 / OpenSSL 3.5.7 reference client, hybrid-only offer | TLS 1.3 selected X25519MLKEM768 (4588). |
| Same reference client, classical-only offer | TLS 1.3 selected X25519 (29). This measures classical compatibility. |
| Initial native CLI trusted HTTP builder, before dc45fff | Selected X25519 (29). Superseded by the continuation measurements below. |
| Browser/PWA, packaged desktop and extension | Unverified against this instance. The native builder check covers only the tested code path. Browser testing still needs a browser profile with isolated CA trust. |
| Licence, revocation and validation | For each purpose, local workerd 1.20261012.1 signed fresh ML-DSA-65 fixture bytes with the opt-in flag. Node Web Crypto verified the signature and rejected modified payload and signature bytes. Node labels the API experimental. |

The initial issuer check exercises purpose-prefixed bytes with an invalid business payload. The continuation adds production envelope and lifecycle checks; deployed configuration and FIPS module validation remain outside this evidence.

## Continuation in the regular checkout, 2026-12-03

Local `main` now includes dc45fff (native AWS-LC/rustls hybrid preference) and
0102df0 (ML-DSA issuer support). The unfinished Firefox fixture was copied from
the worktree without removing its original files. No production vault, issuer
key, deployment, remote branch or release was changed.

| Local check | Result and limit |
| --- | --- |
| Actual Vault HTTPS, native trusted builder and Firefox 159 | Both selected X25519MLKEM768 (4588), verified the disposable CA and received the protected route's 401. Both rejected an untrusted certificate. This is transport evidence, not an authenticated browser/PWA ceremony. |
| Classical-only Vault server | Node, Firefox and the native client selected X25519 (29) and reached the same protected route. Hybrid preference retains classical-server compatibility. |
| Firefox device-key capability | `crypto.subtle.generateKey('ML-DSA-65', false, ['sign','verify'])` returned `NotSupportedError` in the tested engine. No private key was exported. |
| Manage/Admin issuance | Actual local Worker request/approval/download/rotation/closure flow passed for Ed25519 and ML-DSA-65. Billing issuance, validation and revocation also verified through the server parser. All email/provider transports were mocked. |
| Issuer lifecycle | The complete subscription suite runs with fresh keys under both suites: restart, outages, forged/oversized/replayed leases, revocation, refresh credential rotation, offline expiry, recovery and clock rollback. Operator installation tests cover higher-sequence suite transition, subsequent rotation and rollback refusal. |
| Packaging/deployment configuration | Release planning rejects mixed suites before building an unusable pin set. Manage/Admin generated config includes the opt-in runtime flag and algorithm, keeps private keys out of vars, and rejects mismatched issuer material. No publication was performed. |
| Vault compatibility | Rust crypto tests cover existing root/vault unwrap, tampering, bounds and credential rewrap preserving old vaults. The isolated server regression covers real OPAQUE/PostgreSQL, enrollment/rotation, signed sync, upgrade and backup checks. Native tests cover durable offline queues, conflicts and encrypted import. These checks do not establish PQ authentication. |

The broader native suite exposed raw reqwest constructors without a selected
provider. Offline unlock now retains the already configured trusted client;
test clients use the shared provider builder. Production key generation and
data formats are unchanged by this correction.

### Trust and rollout contract

ML-DSA JWS binds algorithm, key ID and purpose in the signed protected header.
The server bounds the source to 8192 bytes before JSON parsing, validates the
envelope/header shape and canonical base64url, requires a 3309-byte signature,
and verifies against an operator-provisioned public key. Pins allow at most
eight keys, each at most 4096 characters, all in one suite. An incoming record
cannot add a key or request a suite fallback. Removed pins and altered headers,
payloads and signatures fail closed.

Existing Ed25519 installations remain valid. Changing suites requires an
upgraded verifier and an explicit operator installation of the new pins and a
higher-sequence licence. Older verifiers cannot consume ML-DSA envelopes; do not
change their issuer first. Same-suite overlap is supported, and removing an old
pin retires it. Offline cached validation never extends its signed validity;
expired grace becomes read-only and clock rollback stays locked. This is local
operator trust provisioning, not an automatic cross-suite trust announcement.

### Remaining boundaries and exact blockers

- **Browser device/enrollment/sync signatures:** the tested browser cannot create
  the required nonextractable ML-DSA key. `browser-enrollment.mjs` and
  `signed-sync.mjs`, native ed25519-dalek and the sync v1 32-byte key/64-byte
  signature contract remain classical. A coordinated versioned migration needs
  a maintained browser key implementation with an acceptable custody model;
  substituting an exportable JavaScript key would change that boundary.
- **Vault password authentication:** the pinned opaque-ke 4.0.1 profile uses
  Ristretto255. TLS key exchange does not replace its OPRF or authentication
  protocol. There is no reviewed PQ replacement profile/migration in this repo;
  keep OPAQUE and its existing protections until that protocol dependency is
  available and independently reviewed. No ad hoc PAKE was introduced.
- **Manage passkeys:** current registration and verification explicitly allow
  COSE -7/-257 in customer-passkeys.mjs. The Firefox Web Crypto probe is not a
  WebAuthn authenticator capability test. No ML-DSA authenticator ceremony was
  established, so existing passkeys remain enrolled and unchanged.
- **Admin upstream identity/certificates:** the existing Access RS256 verifier
  and provider-controlled certificate chain remain classical. Local changes
  cannot upgrade upstream signing credentials. Operator sessions retain their
  existing authentication and CSRF checks.
- **Packaged/platform coverage:** Firefox measurements cover this engine and
  the native test covers the shared Rust client builder used by desktop.
  Installed PWA, extension, packaged GUI and other OS handshakes are not measured
  here. No claim of complete end-to-end PQ protection or deployed rollout is made.
- **Storage and recovery:** symmetric vault/record encryption was retained.
  Whole-installation backup restore, physical recovery-kit use and production
  wrapping-key rotation were not performed. A storage-format migration is not
  part of these changes.

### Repeatable local commands and receipts

Use `node tests/internal/run.mjs --run pqc-issuer-flow` for Worker/server issuer
interoperability and `--run pqc-transport -- --firefox` for browser/native HTTPS.
Repeat the latter with `--classical-server` to test compatibility.
`VAULTS_PLAYWRIGHT_MODULE` selects the installed Playwright module and
`PLAYWRIGHT_BROWSERS_PATH` its engines. The Firefox helper uses an isolated
profile/NSS database; build its local helper image when absent:

```sh
podman build -t localhost/127vaults-nss-fixture:local -f tests/internal/server/pqc-nss.Containerfile .
```

`OPENSSL_BIN` can select OpenSSL. No production trust store is modified. The
local continuation logs are retained under `.tools/verification/pqc-continuation/`;
the isolated security runner retains its digest, counts, limits and timestamp in
`docs/security/server-hardening-verification.json`. Its two skipped cases are the
separate PostgreSQL admin-directory and admin-management suites, not the real
OPAQUE/security-hardening tests. See those receipts for the checked scope.

Final checks: 239 isolated server/security passes (2 skips), 142 native passes
(4 opt-in integration tests ignored), 21 crypto passes, 6 desktop passes, 214
Worker/publication passes, and 18 final issuer/configuration/fixture-discovery
passes. Cargo formatting and CLI all-target Clippy passed. The additional
same-suite packaging assertions passed in the release tests. The initial native
provider failure and first-run pnpm setup-output failure were corrected or
cleared and the affected suites rerun successfully.

`dev.ps1`/`scripts/dev.mjs` retain their existing commands and namespace rules;
launcher tests and syntax checks passed. Both publication workflows were
reviewed: sites calls `publish-sites.ps1 -Revision`, while release calls
`publish-workflow.ps1` with revision, version, label, attempt and Mac packages.
Their arguments and receipts are unchanged. Their shared release planning and
Worker config paths have regression coverage above; ML-DSA stays opt-in and
existing Ed25519 deployment configuration remains the default. Neither workflow
was dispatched. Release-time CodeQL for an eventual exact release commit remains
a release gate, not evidence supplied by these local tests.

## Shared-core PQ device authentication

The new Rust/WASM path supersedes the earlier browser-device-key blocker.
Firefox still lacks native Web Crypto ML-DSA, but the shared core now signs with
ML-DSA-65 through opaque handles. There is no seed export method in the browser
ABI. This is software core custody, not a hardware-backed key claim.

RustCrypto `ml-dsa` is pinned to 0.1.2 with allocation, zeroization and fallible
randomness. Reviewed sources: [crate documentation](https://docs.rs/ml-dsa/0.1.2/ml_dsa/),
[decomposition advisory](https://github.com/RustCrypto/signatures/security/advisories/GHSA-hcp2-x6j4-29j7),
[hint-index advisory](https://github.com/RustCrypto/signatures/security/advisories/GHSA-5x2r-hc65-25f9),
and [UseHint advisory](https://github.com/RustCrypto/signatures/security/advisories/GHSA-h37v-hp6w-2pp8).
The pinned version is later than all three fixes. This dependency review is not
an independent audit of the integration or library.

### Secret and public input trace

`Core::create_device_signer` obtains a fresh 32-byte seed from `getrandom`. It
retains the seed in a zeroizing entry scoped to that core instance. Temporary
seed copies and expanded keys use zeroization. The existing root-subkey HKDF
helper derives a wrapping key from the unlocked random account root, using the
public salt label `127Vaults/ECF1/root-subkeys` and public purpose label
`127Vaults/ECF1/device-signing-seed/ML-DSA-65/1`. The authenticated context binds
tenant, account and device. Its epoch is signing-envelope format epoch 1,
independent of password epochs: rewrapping the same root preserves the signer.

The existing XChaCha20-Poly1305 envelope helper generates a fresh 24-byte nonce.
The 205-byte persistence envelope contains authenticated metadata and an
encrypted seed. Different roots, accounts, devices, pins and altered ciphertext
are refused. Signing uses fresh `getrandom::SysRng` randomness. An injected
entropy failure returns no signature. Lock/release invalidates the handle.
Native files and browser IndexedDB retain public pins and encrypted envelopes.

Signature framing names suite/version, one of eight public purposes, bounded
length and message. Public keys are exactly 1952 bytes and signatures 3309
bytes; messages are bounded to 65536 bytes before signing. Unknown purposes and
malformed encodings fail closed. Enrollment input is bounded before parsing.
Native/browser security response readers enforce 8192 bytes before JSON parsing.

### Authentication and trust transition

Schema 11 adds device public pins, five-minute one-use challenges and a session
flag. Frozen schemas 1–10 are unchanged. Migration rehearsal preserves existing
rows and ciphertext. Backup, restore and upgrade scripts recognize schema 11;
unknown manifests fail closed. Older executables refuse its new manifest.

Enrollment requires an active session authenticated within ten minutes, exact
Origin/current CSRF, current Ed25519 device possession and possession of the new
ML-DSA key. The challenge binds tenant/account/device, credential epoch, old/new
pins, generation and expiry. Replacing a PQ pin also needs the previous PQ key.
No HTTP operation removes a PQ requirement. Successful enrollment or rotation
revokes the device's sessions.

Browser/PWA and native unlock stage the encrypted seed before the server can
enforce it. With an upgraded server they enroll, then repeat full sign-in. The
server requires both Ed25519 and purpose-framed ML-DSA over the existing
OPAQUE/root transcript before creating a PQ-authenticated session. It rechecks
the pin during session creation. Confirmed client records refuse a later
classical-only response. A lost enrollment reply leaves the staged identity
available for the next sign-in. The shared native path also serves desktop and
native extension handoff. Internal Cloud mounts the same handler through its
tenant-scoped pool; the overlay applies RLS to all new tenant tables.

### Verification and remaining scope

`node tests/internal/run.mjs --run pqc-device-keys` exercised actual Firefox
WASM signing for all eight purposes and independent Node/OpenSSL verification,
encrypted restart, tampering, bounds and lock/release. The receipt is
`.tools/verification/pqc-continuation/device-keys.json`. Real PostgreSQL/OPAQUE
tests cover enrollment, two-proof sign-in, missing-proof refusal, session
revocation and previous-key-authorized rotation. Browser tests cover durable
ordering, interrupted replies and changed bindings; a native HTTP test verifies
both transmitted proofs. Native and browser seed restoration remains valid
after credential rewrap of the same root.

This adds a PQ device factor; it does not turn Ristretto OPAQUE into a PQ PAKE.
Sync-history/checkpoint signatures, direct enrollment approval signatures,
credential-rotation authorization, Manage/Admin account authentication and
upstream certificate/identity-provider signatures still need their integrations.
Purpose values for these paths are primitives, not claims of enforced PQ
protection. Symmetric vault encryption is retained. No public security claim,
production key, deployment or release was changed.

### Credential-change authorization

PQ-enrolled devices now require an additional purpose-7 ML-DSA authorization at
both credential-rotation preparation and commit. It covers the exact existing
canonical request authorized by Ed25519: origin/session binding, account/device,
current/new credential epoch, replacement device, registration transcript,
wrapped root and encrypted settings. A valid session and classical signature
cannot bypass a missing or wrong-purpose PQ proof. Legacy devices preserve the
existing checks until their authenticated PQ enrollment.

The native client constructs each canonical authorization once and signs that
same value with both suites. The real PostgreSQL/OPAQUE regression verifies
missing-PQ refusal before preparation, missing/wrong-purpose refusal before
commit, successful password rotation preserving the random root and PQ identity,
revocation of the old session, and successful two-proof login at the new epoch.
The WASM bridge now exposes the existing reviewed `rewrap_root` operation
without exporting its key, allowing the same preservation check across runtimes.
This supersedes credential-rotation authorization in the remaining-scope list
above; sync history/checkpoint and the other named boundaries remain separate.

### Actual browser application authentication

The transport fixture now accepts `--firefox --authenticate`. It creates fresh
synthetic owner credentials and an encrypted root through the reviewed OPAQUE
and core adapters in its empty disposable PostgreSQL instance. A fresh fixture
issuer signs the local installation licence before server startup, and the
fixture supplies a persistent local clock file. It does not exercise production
onboarding, email or a live account.

It then drives the production Firefox application through its username/password
flow. The database verifies that the original classical session was revoked,
exactly one live PQ-authenticated session remains, and generation 1 is retained
after locking and repeating unlock. The signing seed stays in the browser's
root-wrapped local record. The test invokes the application's actual lock
command through its existing hidden command bridge. The server observes the
handshake groups throughout. A machine-readable receipt is retained at
`.tools/verification/pqc-continuation/actual-browser-authentication.json`.

```sh
node tests/internal/server/pqc-transport.mjs --firefox --authenticate
node tests/internal/server/pqc-transport.mjs --firefox --authenticate --classical-server
```

The production web assets and generated WASM must be built first with the
existing `node scripts/build-fixture.mjs` and web build/check command. The
ordinary credential-free transport check remains available without this flag.

### Hybrid sync, checkpoints and delegated device approval (schema 12)

New browser and native writes use sync protocol 2 when an encrypted device ML-DSA
identity exists. Ed25519 and ML-DSA-65 sign the same canonical operation plus its
operation ID, under PQ purpose 5. The ID binds the PQ public key and generation.
The server compares that key and generation with the enrolled device pin before
accepting a new write. Accepted legacy receipts remain replayable; automatic PQ
enrollment waits for existing offline queues to drain. Historical version 1
operations remain readable. Clients verify both signatures, retain generation
pins from cached history, and reject a return to classical operations after PQ
operations for the same device in that history.

Production self-hosted and tenant handlers sign checkpoints with both suites.
The PQ checkpoint key is derived from the existing random 32-byte checkpoint
seed through HKDF-SHA-512 with public salt `127Vaults server signatures v1` and
public info `ML-DSA-65 checkpoint seed:<installation UUID>`. These labels contain
no secrets; tenant UUIDs separate keys. Node's maintained ML-DSA implementation
imports the derived seed; temporary DER and derived seed buffers are cleared.
Failure aborts startup/request handling. Checkpoint purpose 6 and the PQ public
key are bound by both signatures. Hashes include both signatures. Clients refuse
checkpoint PQ-key replacement or downgrade after the first PQ checkpoint.
Initial migration still relies on the already pinned classical checkpoint key;
this does not retroactively make pre-migration trust quantum resistant.

Schema 12 adds bounded PQ evidence and device-key history without rewriting
ciphertext or existing signatures. Enrollment and rotation archive their signed
transition certificates. Certificate distribution and independent verification
of a newly encountered peer's trust chain remain future work: first observation
of a peer's operation key is authenticated by the existing Ed25519 identity.
Cached generation pins prevent subsequent replacement of that generation.

An enrolled approver now supplies purpose-3 PQ approval as well as Ed25519 for
both enrollment APIs. The rendezvous stores the approving PQ key and signature;
completion rechecks the still-active approver and its current PQ pin. Browser
and native joining clients verify returned PQ approvals. Legacy approvals remain
available only for approvers that have not enrolled a PQ identity.

Validation for this batch includes native/protocol unit tests, browser tests,
Node-to-Rust/WASM hybrid signature verification, migration/upgrade/backup tests,
and the isolated PostgreSQL security regression. The PostgreSQL check exercises
missing/wrong PQ write rejection, durable hybrid append/fetch/receipt replay,
hybrid checkpoints, and mandatory PQ delegated approval. Four native tests need
explicit external fixtures/OS-store access; the server regression retains its
explicit admin database skips. Actual Firefox application verification from the
previous batch covers authentication; actual native/browser sync UI interaction
has not been rerun for this batch.

The dev launcher now reads the current schema version from the server module
instead of its stale hard-coded schema 6 readiness check. `dev.ps1` delegates to
that launcher unchanged. Both publication workflows still invoke their existing
scripts; schema-aware upgrade/restore entry points now admit schema 12. No
publication, workflow dispatch, push, live vault or customer email is involved.

Remaining authentication boundaries are still Manage email/passkey login and
Cloud Access-backed administration. They must not be represented as fully PQ
authenticated. The reviewed OPAQUE dependency still uses a classical group;
replacing it requires a maintained reviewed PQ augmented-PAKE implementation.
The current IETF PQ-PAKE work is a draft, not a drop-in replacement:
https://datatracker.ietf.org/doc/html/draft-vos-cfrg-pqpake . Existing password and
independent-device protections remain in place; no custom PAKE was introduced.

Final batch checks: isolated server/PostgreSQL 246 passed, 2 explicit skips;
native CLI 143 passed, 4 explicit ignores; protocol 2 passed; browser and hybrid
interop 101 passed; launcher/publication regressions 120 passed. Affected Rust
Clippy targets, production web build, syntax and whitespace checks passed.
Detailed logs remain in `.tools/verification/pqc-continuation/`; the source-bound
PostgreSQL receipt is committed as `server-hardening-verification.json`.

### Manage/Admin device proofs and peer certificate verification

Manage and Cloud Admin now use the same bounded ML-DSA-65 ceremony verifier.
Their primary authentication remains in place: email/passkey for Manage;
Access MFA plus the independent operator credential for Cloud Admin. A protected
primary session alone cannot access the account or forward a Cloud command.
A fresh one-use challenge binds the origin, realm, account, browser challenge
cookie, primary session, device key ID/public key, operation and expiry. Login
uses the existing public protocol purpose 1, enrollment/recovery purpose 8;
the signed binding explicitly separates Manage, Admin and each operation.
Verification uses maintained platform Web Crypto ML-DSA with the exact same
framing as the Rust core. Unknown algorithms or failed native verification do
not fall back to classical verification.

Browser signing uses the existing reviewed ECF1 core. A fresh random 32-byte
master input and independent 32-byte secret create a random root; the core then
creates a fresh ML-DSA device identity. Both unlock inputs are encrypted together
with AES-256-GCM under a separately generated nonextractable browser CryptoKey,
with a fresh 12-byte nonce. AAD binds realm, origin and account. Origin/account
hashes supply public scope UUIDs only and are kept separate from secret inputs.
IndexedDB atomically adds the staged record before server enrollment. The record
contains the nonextractable wrapping key, public IDs, root/signer envelopes and
encrypted unlock material; it contains no plaintext signing seed or unlock
inputs. Signing restores opaque core handles, clears transient unlock bytes,
and locks/frees the core on success or failure. Nonextractability is a browser
API property, not a claim of hardware protection or resistance to active XSS.

An existing protected account cannot enroll another browser using only its email
or passkey session. Recovery additionally requires a separately saved random
256-bit code. The server retains an account-bound HMAC verification record.
A successful recovery atomically inserts the new public pin, revokes previous
pins and rotates that code. Concurrent challenges cannot reuse a recovery code.
Recovery has no email-only fallback. Losing both registered browsers and the
recovery code therefore does not silently weaken authentication. Existing
sessions stop authorizing access when their public pin is revoked. An account's
recovery record keeps the PQ requirement sticky even if an enable flag is later
removed. Initial migration still relies on the primary account authentication;
it cannot retroactively protect a previously compromised account.

Cloud Admin no longer accepts a valid Access assertion as its sole authority.
It also requires the independent operator HMAC session, a registered PQ device
session bound to that exact operator session, and a still-active device pin.
A new operator session cannot reuse an older PQ session. Normal Admin APIs keep
their existing random operator credential and HMAC-SHA-256 session protection;
these symmetric controls do not depend on RSA/elliptic-curve hardness. Operator
cookies now use the host-only `__Host-` prefix and root path so Cloud commands
receive the same independent primary session. Operators must sign in again after
that cookie migration. Upstream service credentials stay in the Worker, and
request/certificate/upstream JSON bodies are bounded before parsing.

D1 migration `0009_site_pqc.sql` adds encrypted public-pin records, one-use
challenges and recovery verification records without altering customer contact,
license, invitation or payment data. Website builds enable the maintained
`webcrypto_modern_algorithms` flag independently of the license issuer algorithm.
Private site asset allowlists stage the existing WASM core and the common
browser authentication module. Public sites receive neither executable asset.
Private-site CSP permits WASM compilation; local preview serves correct JS/WASM
MIME types and captures email only. `pnpm sites:local` builds the reviewed browser
assets first. Both publication entry points build those assets before site
checks; neither workflow has been dispatched or published during this work.

Peer sync now retrieves signed device-key history through an authenticated,
vault-scoped endpoint: at most four entries per page and 64 generations per
device. Browser and native verifiers check the classical device proof, new-key
ML-DSA possession and, for rotation, the previous PQ key's signature. They bind
tenant, device, generation and public key and reject gaps, substituted keys,
wrong-purpose proofs and oversized chains. Browser downloads bound each page
before JSON parsing and cap total certificate bytes; native transport bounds
response and accumulated history sizes. Operations require a verified or
previously remembered generation pin. The new verifier is in the PWA asset and
dev-server maps, so it is available offline and contributes to shell revisioning.

An old schema-11 history row lacking a certificate can only anchor verification
when its PQ public key was already remembered. A fresh client must not promote
that unsigned server-supplied row into a trusted PQ anchor. Such migrations need
a trusted pin handoff; they intentionally fail closed rather than claim trust
that the historical database never recorded. Generation-one certificates still
bootstrap from the established classical device identity; subsequent rotations
require the previous PQ key. This is an explicit initial-trust boundary.

Verification is scripted in `scripts/pqc-auth-regression.mjs` and its `--extended`
mode. It uses offline containers, read-only source, empty target environments,
bounded scratch/resources and synthetic identities. SQLite exercises the D1
SQL contract; Node Web Crypto and the production WASM signer exercise the real
signature framing and encrypted-key restore. This is distinct from a workerd
runtime deployment check. PostgreSQL regression additionally exercises actual
stored enrollment/rotation certificates, scoped retrieval and browser chain
verification. Receipts are retained in `pqc-authentication-verification.json`,
`pqc-authentication-regressions.json` and `server-hardening-verification.json`.

Relevant maintained runtime references:
- https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- https://nodejs.org/download/release/v24.20.0/docs/api/webcrypto.html

The OPAQUE password layer and initial WebPKI/device bootstrap are still classical
boundaries where the platform/reviewed protocol does not supply a deployable PQ
replacement. Adding a PQ device factor does not change that fact or justify an
unqualified claim that every authentication primitive is post-quantum.

#### Final recovery and runtime verification

Protected sessions can replace a missing or compromised recovery code only with
another fresh device proof and recent primary authentication. Replacement uses
a version guard so two pending replacements cannot both succeed. This also
handles an enrollment reply lost after the server committed: the staged signing
identity can authenticate again and obtain a new recovery code without an
email-only reset. An account with only revoked historical pins still cannot
re-enroll from primary authentication alone.

Recovery creates a fresh signing identity even when a previously revoked browser
returns. Its previous encrypted record is journaled before activation, allowing
interrupted transitions to restore a still-active prior identity. The journal is
cleared after successful proof/session confirmation. No revoked private key is
re-activated merely because the same browser presents a recovery code.

The local preview now uses the same maintained workerd generation bundled with
the pinned Wrangler, rather than the older standalone Miniflare runtime that did
not recognize the modern-crypto flag. Its resource persistence root is explicit.
A regression starts the old runtime, writes synthetic D1 and R2 records, then
verifies those records survive the switch without resetting the preview.

The actual Firefox check is `pnpm test:pqc-auth:browser` (set
`VAULTS_PLAYWRIGHT_MODULE` and `PLAYWRIGHT_BROWSERS_PATH` to an already installed
Playwright/Firefox toolchain). It drives the production Manage UI against local
workerd and disposable D1 with local email capture. It verifies automatic
enrollment, encrypted/nonextractable-key storage, reload, fresh sign-in,
PQ-authorized recovery-code replacement, a second browser's recovery, revocation
of the old session, recovery of a previously revoked browser with a fresh key,
removal of its prior encrypted journal and an intentionally lost enrollment
response. Its receipt contains no credentials or recovery codes. External
browser requests are blocked and no production accounts or keys are used.

This supersedes the earlier unverified Manage/Cloud-Admin device-factor and peer
rotation-chain entries. The explicitly described initial trust, legacy unsigned
anchor and classical OPAQUE/WebPKI limits remain; the code does not silently
weaken an enrolled factor to conceal those limits. No publication or live
provider activation was performed.

Final checks for this batch passed: native CLI 143 tests plus 3 protocol tests
(4 explicit native fixture ignores), affected Rust Clippy targets, the isolated
PostgreSQL suite (246 passed, 2 explicit admin-database skips), 141 browser/site
regressions, 242 publication/control-plane regressions, 62 site tests plus the
real-workerd authentication gate, and 21 launcher/startup tests. The production
web build, server/site syntax, locked Cargo metadata, PowerShell publication
entry-point syntax and whitespace checks passed. The actual Firefox receipt
covers recovery-code renewal, fresh-key recovery, revoked-browser re-entry and
an intentionally discarded enrollment response. These counts overlap where
standard gates deliberately rerun shared cases; they are not a unique-test sum.

The one-use challenge is now consumed only when its account, primary-session
hash and browser-cookie hash match. A different principal or browser cannot
invalidate another browser's pending challenge by learning its public ID.

### Passkey and platform continuation — December 4, 2026

Legacy-data migration is out of scope at the owner's request. No existing vault
or profile was deleted or reset by this work. Classical passkey code is retained
behind default-off policy for deliberate future compatibility builds. Classical-only
websites are unsupported by the standard provider; no customer toggle is exposed.

Vault's standard extension software authenticator requires ML-DSA-65 (COSE -49),
and refuses classical-only offers or a failed PQ backend without falling back.
The maintained Rust `ml-dsa` implementation generates a fresh 32-byte portable
seed using fallible OS/browser entropy and produces randomized, standard
WebAuthn signatures over authenticator data and the client-data hash. This is
deliberately separate from the domain-separated device proof protocol. Portable
passkey seeds are password fields inside authenticated encrypted vault items;
root/device handles still cannot be exported through these APIs. Temporary Rust
seed buffers use `Zeroizing`, and JavaScript byte copies are cleared in failure
and success paths. No new salts or nonces are introduced by this signature suite.

Version-2 passkey metadata binds ML-DSA-65 to an exact-host HTTPS origin. Native
storage/retrieval accepts only the 32-byte seed shape for that version, bounds
encoded bytes before decoding and metadata before parsing, and retains the
existing fresh-verification and site restrictions. Offline native tests verify
round trips, redaction and ciphertext-only replica storage. Standard SPKI and
COSE registration/assertion interoperability is independently verified with
Node and SimpleWebAuthn. Fresh credentials are generated for these round trips.

Manage now advertises ML-DSA-65/44/87 when the maintained SimpleWebAuthn runtime
detector supports PQ verification. The encrypted, one-use registration challenge
retains its offered algorithm list, and verification uses that same list. A real
local-workerd portal test registers and authenticates an ML-DSA-65 credential and
checks tampered signatures, origin restrictions, expiry, replay and removal.
The independent registered-browser PQ factor remains mandatory. Classical primary
passkeys are rejected by default; a deliberate compatibility deployment does not
remove an already-enrolled PQ factor.

Extension packages include the generated Rust/WASM module, loaded statically by
the MV3 worker with the required narrow WASM CSP permission. A real packaged Edge
worker test verifies creation and assertion without opening a native host or
live vault. Release fingerprints now include the crypto and WASM sources, and
extension release gates build fresh bindings before staging and testing them.
Development extension preparation runs the same existing build script. Package
installation stages metadata only, so installing dependencies does not require
an already-built WASM module. Launcher and release snapshot regressions cover
these changes without publishing anything.

The real Vault browser checks exposed omitted runtime assets: `pqc-trust.mjs`
was missing from the HTTPS/offline asset maps, and `pqc-device.mjs` was missing
from the dev/runtime-image paths. These omissions prevented the secure client
from starting. Both modules are now included in the relevant server, Vite,
offline-shell and Docker paths. A TypeScript-AST regression follows every static
module import in the offline manifest and checks both HTTP launchers, preventing
another unserved transitive dependency from passing only unit tests.

After the fix, actual Firefox and Edge Vault sign-ins passed against disposable
HTTPS/PostgreSQL: automatic PQ enrollment, revocation of the provisional classical
session, dual-proof authentication, lock and repeated unlock. Both negotiated
X25519MLKEM768, as did the native trusted CLI probe. Firefox trusts a fixture CA
in its temporary NSS profile. Edge first rejects the unknown certificate and
then trusts only the fresh fixture leaf SPKI, without changing Windows trust.
Manage enrollment/recovery also passed in real Edge. Native Rust tests passed on
Windows and Ubuntu WSL, including encrypted offline PQ passkeys and peer-chain
verification. Desktop frontend/native compilation passed on Windows; that is
not a claim of a GUI or OS-credential-store round trip on every platform.

Remaining boundaries are explicit:

- Fully PQ OPAQUE is upstream protocol work. The pinned stable `opaque-ke` suite
  uses a classical OPRF/key exchange. Upstream's prerelease hybrid exchange still
  uses a classical OPRF; switching to it would not establish a fully PQ PAKE.
  Mandatory ML-DSA device proofs remain in force. No bespoke PAKE was introduced.
- Public WebPKI certificates, Cloudflare Access JWT signing and third-party
  platform authenticators are controlled by their providers. Hybrid TLS key
  exchange and the independent PQ device factor do not turn those classical
  signatures into PQ signatures. Initial trust/bootstrap retains its documented
  boundary.
- Actual Edge PWA installation and standalone-mode authentication now pass. The
  initial headless launcher could not launch an app window; the bounded fixture
  now uses an offscreen window manager and independently checks real standalone
  display mode. It authenticates, locks and authenticates again, then removes
  the disposable installation/profile. macOS/mobile hardware and the disabled
  Windows native-passkey picker were not validated by this run.
- Exact-commit CodeQL remains for the push/release workflow. No push, deployment,
  provider email, production account or production key was used.

Maintained implementation/protocol references:

- https://simplewebauthn.dev/docs/advanced/server/pqc-ml-dsa-support
- https://github.com/facebook/opaque-ke/blob/main/CHANGELOG.md
- https://datatracker.ietf.org/doc/html/draft-vos-cfrg-pqpake
- https://chromedevtools.github.io/devtools-protocol/tot/PWA/

Repeatable entry points include `pnpm test:pqc-auth:extension`,
`pnpm test:pqc-auth:vault:edge`, and
`pnpm test:pqc-auth:browser -- --edge` (or run the corresponding Node script
directly). Browser tools and fixture images must already be provisioned as for
the existing Firefox transport fixture. Verification receipts are retained in
this directory and detailed local logs under `.tools/pqc-*.log`.

#### Required PQ defaults and retained compatibility code

This policy supersedes the earlier classical-fallback measurements. Classical
implementations remain in source for deliberate future compatibility builds;
they are off and unavailable in the standard product. Website request fields,
stored passkey metadata and browser preferences cannot enable them.

- `CLASSICAL_PASSKEYS_ENABLED = false` in the shared metadata source is the
  JavaScript build policy. Retained ES256 creation/assertion tests explicitly
  opt into a trusted compatibility policy; normal provider calls do not.
  Native storage additionally requires the `classical-passkeys` Cargo feature
  before accepting version-1/ES256 credentials. All Cargo features default off.
- Manage only offers/verifies ML-DSA passkeys by default. A runtime without PQ
  verification fails closed. `CUSTOMER_CLASSICAL_PASSKEYS=1` is a retained
  operator-only deployment override, never an HTTP or customer-UI option.
  Verification intersects a saved challenge's offers with the current policy,
  and checks the stored credential's actual COSE algorithm on authentication.
- Active extension requests cannot silently fall through to the native browser
  after an unsupported request or a validation error. The other-provider control
  is hidden and its backend action disabled under the standard policy. Disabling
  the entire extension provider remains an explicit user action outside Vault's
  authenticator; that does not make another provider a supported Vault suite.
- Native TLS now uses only AWS-LC's X25519MLKEM768 group and TLS 1.3 by default,
  including its initial trust probe. An already-installed incompatible Rust TLS
  provider produces an error instead of weakening the policy. The retained
  `classical-tls` Cargo feature enables a deliberate compatibility build.
  Standard TLS suites also require AES-256-GCM or ChaCha20-Poly1305; AES-128
  negotiation is not admitted by the standard native provider/listener policy.
  The shared `vaults-transport` crate supplies this policy to CLI, Desktop and
  the standalone installer, including installer downloads, prerequisite downloads
  and the certificate-pinned browser-trust probe. The installer no longer selects
  its old ring-backed client independently. The compatibility feature is forwarded
  explicitly by each consuming package and defaults off.
- Owned Node listeners require the same hybrid group/TLS 1.3 by default,
  including local administration and the internal Cloud HTTPS listener.
  `VAULTS_CLASSICAL_TLS=1` retains explicit operator compatibility; only that
  mode accepts an allowlisted `VAULTS_TLS_GROUPS` override. No runtime capability
  failure automatically selects a classical group.
- Classical provisional Vault sessions are restricted to PQ enrollment. Protected
  vault, sync, settings, account-management and ownership handlers require the
  database-authenticated PQ flag. The flag also requires a registered PQ key.
  Self-hosted and Cloud composition enforce the same rule. Existing principal,
  origin, CSRF, epoch and revocation checks remain in force. A separate explicit
  `VAULTS_CLASSICAL_DEVICE_AUTH=1` operator override retains compatibility code.
  Browser and native clients reject a server that omits a completed PQ proof;
  `CLASSICAL_DEVICE_AUTH_ENABLED` and the native `classical-device-auth` feature
  default off. Failure preserves local identity and encrypted queued work.
- Manage/Admin device proof is required for a fresh account even if the older
  enable flag is absent. `SITE_CLASSICAL_DEVICE_AUTH=1` is the explicit retained
  compatibility switch; it cannot turn off an already-enrolled factor.

These are separate, deliberately scoped switches. A future customer needing
classical website passkeys does not thereby receive classical TLS or an account
authentication bypass. Enabling a compatibility build requires its own policy
review and exact-source verification; no such build was published here.

#### Browser and certificate policy evidence

Cloudflare's support table lists hybrid PQ key agreement as default in Chrome
and Edge 131+, Firefox desktop 132+ (Android 145+) and Safari 26+. Thus the
certificate-signature limitation does not prevent using PQ-protected transport
today. Derivative versions/policies and actual platform behavior still require
specific evidence; ordinary browser support does not prove PWA installation.

Google's December 3, 2026 announcement plans a March 15, 2027 distrust date for
P-256 CA keys in certificate chains. It encourages replacing the site's own
P-256 key as well and describes MTC-based PQ authentication as an upcoming
browser/CA deployment. This is distinct from hybrid key agreement. The post
does not establish how every manually installed private trust anchor is treated.

New private CA and leaf generation now use P-384 and SHA-384 through the existing
scripted issuance flow. P-384 is still classical; this change addresses the
announced certificate-policy direction and does not claim PQ authentication.
Leaf renewal preserves the existing CA and warns if that CA uses P-256; it does
not silently rotate the trust anchor or change installed client trust. Existing
certificate files and Cloudflare-managed certificates were not replaced.

References checked December 4, 2026:

- https://developers.cloudflare.com/ssl/post-quantum-cryptography/pqc-support/
- https://blog.google/security/keeping-https-connections-safe-in-chrome/

#### Local completion evidence

The final default-policy checks passed on Windows and Ubuntu WSL, including the
shared transport and standalone installer. Default and explicitly enabled
compatibility builds passed Clippy. A conflict test proves that a preinstalled
classical provider is rejected; another proves that merely compiling the
compatibility feature cannot weaken the shared default entry point.

Actual Edge standalone-PWA authentication passed with provisional access denied,
PQ enrollment, revocation of the provisional session, repeated dual-proof
authentication and real standalone display mode. CLI and standalone installer
connections negotiated X25519MLKEM768. Both clients rejected a classical-only
server by default, and both reached the expected protected/health routes only
under the explicit compatibility build. Ordinary Firefox/Edge Vault and Manage
enrollment/recovery checks also passed, as did the packaged MV3 signer.

The server regression passed 248 cases with two explicit database-role skips;
the extended PQ suite passed 143 cases; extension tests passed 40 cases. The
149-case intake/domain run initially identified five email-only billing/directory
fixtures. Those fixtures now perform the real PQ ceremony, and all five affected
cases passed without a policy rollback. Publication/launcher/TLS unit checks
passed 108 cases, with the affected nine release checks rerun after adding the
shared transport dependency. The disposable P-384 issuance/renewal fixture
passed and preserved the CA and previous leaf. Counts overlap across standard
gates and are not a unique-test sum. Receipts distinguish whole-suite results
from targeted corrections and retain source provenance without credentials.

No existing vaults, profiles, trust stores, issuer keys or deployed certificates
were migrated. No publication, push or production email occurred. CodeQL is
configured for the subsequent push; its result for this commit remains pending.

### Issuer defaults and operator compatibility

New private-trial provisioning, disposable issuer generation, local site previews,
offline licence/revocation signing and deployment preflight now require ML-DSA-65
by default. Key generation uses Node's maintained cryptographic implementation
and fresh operating-system entropy. Worker signing uses Web Crypto with the
modern-algorithms runtime flag. Public-key pins are bounded, use one suite, and
remain separate from private material. Failed generation, import, key matching
or signing stops the operation; existing issuer files are never replaced.

Classical issuer code remains available only through trusted operator policy:
deployment configuration needs both `issuerAlgorithm: "Ed25519"` and
`allowClassicalIssuer: true`, producing `ALLOW_CLASSICAL_ISSUER=1` in the Worker.
Provisioning/key-generation tools accept `--allow-classical-issuer`; offline
signing and local preview accept `--allow-classical-issuer true`. The release
entry point has `-AllowClassicalIssuer`; coordinated release preparation carries
the configured policy into catalogue preparation and its isolated acceptance
driver. No customer-facing control enables this policy. Existing classical keys
fail preflight under the default policy and require deliberate operator action.

Worker licence verification rejects classical envelopes by default, including
development licences and signed validation leases. Its signer cache binds the
algorithm, compatibility policy, public pin and private material, so cached
credentials cannot survive policy tightening or key changes. Only authenticated
operator development-licence uploads receive a 12 KiB request limit for larger
ML-DSA signatures; other request limits are unchanged, and licence verification
still enforces its separate 8 KiB envelope limit.

This closes issuer provisioning/default-policy gaps. Fully PQ password PAKE,
browser HTTPS certificate authentication and third-party authenticators still
depend on upstream capabilities described above. These changes do not make
those remaining boundaries post-quantum.

### Native certificate-authentication blocker resolved

The pinned Rustls/AWS-LC/WebPKI dependencies already implement ML-DSA-65
certificate and TLS CertificateVerify verification. Private-server CLI/Desktop
connections now use a per-client provider restricted to that algorithm for both
certificate chains and handshake signatures. They trust only the explicitly
supplied installation CA, retain hostname/expiry checks, require TLS 1.3 with
X25519MLKEM768 and 256-bit cipher suites, and cannot be weakened by a process-wide
provider. CA bundles are bounded before PEM parsing and capped at eight roots.
The installer uses the same path for its private-server certificate probe.
Public Cloud/download/prerequisite endpoints retain their separately documented
provider-controlled WebPKI boundary; they are not covered by the private CA.

New scripted CA/leaf issuance defaults to ML-DSA-65. Renewal preserves the PQ CA
and previous leaf. P-384 generation remains behind `--classical-certificates`;
renewing an existing classical CA without that explicit option fails before
changing it. The default native build rejects classical private identities;
`classical-tls` is the retained, default-off compatibility build. Browser trust
import instructions are not offered in the default installer, because importing
a CA cannot provide a missing browser algorithm. Existing live keys are untouched.

The native identity fixture accepts a real ML-DSA CA/leaf TLS server and rejects
a classical CA with a PQ leaf, a PQ CA with a classical leaf, and an entirely
classical chain. The actual Vault/PostgreSQL fixture also exercises the CLI and
installer against ML-DSA certificates. The existing disposable issuance test
now covers PQ defaults, renewal, and explicit classical compatibility.

Rechecked upstream sources on December 4, 2026: `opaque-ke` stable still uses
a classical OPRF; its prerelease hybrid exchange is not a fully PQ PAKE.
The November 2026 PQ-PAKE Internet-Draft remains protocol-development work, not
a reviewed drop-in replacement for the deployed password protocol. Public
browser certificate signatures and Cloudflare Access signatures remain
provider-controlled. No new cryptographic protocol was invented to conceal
these limits. First-contact peer trust also retains its documented initial
identity boundary. This native fix does not establish full PQ coverage.

- https://docs.rs/rustls/latest/src/rustls/crypto/aws_lc_rs/mod.rs.html
- https://github.com/meta/opaque-ke/blob/main/CHANGELOG.md
- https://datatracker.ietf.org/doc/html/draft-vos-cfrg-pqpake-04
- https://developers.cloudflare.com/ssl/post-quantum-cryptography/pqc-support/

### First server trust and one-use pairing

Initial native trust now requests a bounded, strict versioned server-identity
response over the pinned ML-DSA TLS connection and compares its installation ID
with the operator-supplied connection file before saving CA/profile material.
The live Vault fixture proves a mismatched installation ID is rejected without
saving trust and a matching identity succeeds. Address changes pass through
the same check. The CA fingerprint still requires a trusted operator handoff;
a connection file is not authenticated merely by carrying its own checksum.

Device-pairing completion now rejects consumed and expired approvals even with
a valid possession signature. Polling cannot reissue a consumed approval.
PostgreSQL acceptance covers a valid second-device enrollment, substituted
keys, mismatched principals, expiry, repeated approval and repeated completion.
This intentionally replaces the prior lost-response idempotence contract. A
lost completion reply requires reconciling the already-created device rather
than consuming the approval again.

Local checks used fresh disposable PostgreSQL and captured/mock email, without
recreating the existing workstation database. Server/OPAQUE setup, account
recovery and device lifecycle tests passed; real Edge Manage enrollment, repeat
login and recovery passed. Manage/Admin PQ challenge/recovery handlers passed
with synthetic principals; Admin was not exercised through the real Access
provider or a full Admin browser flow. The default private ML-DSA endpoint
remains unsupported by browsers lacking PQ certificate signatures, so a fresh
Vault browser setup/login/recovery round trip is not established by these
native/API results. Fully PQ PAKE and initial peer bootstrap limits remain.

Verification logs for the final exact commit are retained under
`.tools/pqc-first-trust-*.log`; committed receipts describe the preceding
verified source, and final rerun receipts are retained separately outside Git
to avoid changing the commit under test. No production, push, deployment or
OS trust modifications were performed.
