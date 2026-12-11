# Browser HTTPS default and Mac Desktop connection diagnosis

## Implemented policy

Fresh installations now generate a conventional P-384 CA and leaf certificate by
default. The browser endpoint uses TLS 1.3 and offers hybrid or conventional key
exchange. This enables ordinary browser implementations without requiring ML-DSA
certificate support; the private CA must still be independently verified and trusted.
No ignore-certificate-errors option, HTTP fallback or implicit OS trust import was added.

Native Desktop/CLI/installer clients pin only the supplied installation CA, require
TLS 1.3, X25519MLKEM768 hybrid key exchange and the existing 256-bit cipher suites.
Their default certificate verifier accepts supported conventional or PQ certificate
chains. Conventional certificate authentication is not claimed to be post-quantum.
The strict pq_identity_http_builder remains unchanged in purpose: it requires ML-DSA
for both chain and handshake signatures. Explicit --pq-auth issuance and the
VAULTS_TLS_PROFILE=pq-only deployment profile retain strict PQ deployment capability.
The server checks the strict profile's leaf and CA algorithms before listening.

Renewal preserves the existing CA algorithm and bytes. Requesting a different
certificate algorithm during renewal is rejected; an existing PQ installation is
not automatically given a new CA by this default change. Changing the running Mac's
CA needs an explicit migration, new connection material and a controlled restart.

## Mac checks before changing the running installation

On the actual Intel Mac, TCP to 192.168.68.63:12780 succeeds. Both existing browser
URLs fail the system HTTPS client's TLS handshake. A compiled native Rust probe
against that same live endpoint succeeds with pinned CA/hostname verification,
required hybrid key exchange, strict ML-DSA identity and HTTP 200 /health/live.
This confirms that native PQ transport is supported on this Mac and the endpoint
is reachable; it does not depend on importing the CA into Keychain.

A separate disposable conventional-certificate Admin fixture passed on the Mac:

- Normal issuance generated a fresh P-384 CA and leaf.
- curl fetched the actual customer Admin handler's HTML with --cacert and no insecure flags.
- macOS security verify-cert accepted the chain and loopback hostname using an explicit root, without adding it to a keychain.
- The native client accepted the same conventional chain while retaining required hybrid PQ key exchange.
- Renewal fixtures confirmed that both conventional and explicit PQ CAs retain their trust anchors; cross-algorithm renewal is rejected.

This did not install a root into macOS or prove browser trust-store enrollment. The
fixture was stopped and its disposable certificates removed. The installed server,
its CA, keys, database, volumes, license state and Desktop profile were not changed.

## Separate Desktop problem

The running Mac Desktop is 0.1.28. Its saved profile uses the same URL as the live
server but a previous installation ID ending 6432 and a CA that differs from the
live installation ending 7a96. A URL alone does not identify a server securely.
Reimporting a replacement server as an address change must not overwrite that trust.
The old UI could incorrectly collapse the resulting connection-file mismatch into
"server could not be reached".

The updated Desktop exposes the saved installation ID, detects a different imported
installation, and asks before creating/selecting a separate server profile. TLS and
installation identity must verify before selection. The previous encrypted vault,
credentials and root profile remain in place. Reimporting that server's connection
file can select the preserved profile again. Switching is rejected while a vault is
unlocked. Setup status refreshes on installation-ID changes even when the URL is
unchanged. Identity mismatch and TLS failures now retain their diagnostic categories.

This diagnosis is consistent with the saved-profile evidence and import code; the
actual user's failed UI action was not replayed against their current profile.
No new Desktop package has been installed on the Mac or switched its profile.

## Relevant sanity checks

The native TLS fixture passed strict and default certificate policies for PQ and
conventional chains, and rejects conventional-only key exchange for both native
policies. Desktop profile selection/preservation/return tests passed. Desktop
TypeScript, Rust compilation and Clippy passed. Installer, transport, certificate,
connection-help, public guidance, launcher and workflow checks passed. New dependencies
(base64, uuid and atomic-write-file) were already locked elsewhere in the workspace;
no new cryptographic implementation was introduced.

Existing issuance and Rust root/verifier helpers are reused. OpenSSL generates fresh
CA/leaf private keys through its existing reviewed issuance script; failures stop
before replacing live pairs. The profile selector contains only a canonical UUID,
is bounded before parsing and cannot select arbitrary paths. Imported server IDs,
CAs and HTTPS responses retain existing bounds and pinned verification. Strict PQ
code remains in scan coverage. Exact-source CodeQL and full release acceptance still
require the normal release process; no push or publication was performed.

The development launcher and both publication workflows retain their commands and
arguments. Their TLS outputs now follow the documented new-install default; existing
CA renewal remains stable. Syntax and relevant launcher/workflow regressions passed.

Receipts: .tools/verification/setup-2026-12-11/mac-native-live-probe.log,
mac-browser-https.log, mac-browser-https-receipt.json, mac-cert-renewal.log,
native-cert-matrix.log, profile-tests.log, profile-types.log and browser-tls-clippy.log.
The public synthetic native TLS matrix receipt is
[the native verification record](../security/pqc-native-identity-verification.json).

## Remaining rollout work

There is still no working browser URL for the old PQ-certificate installation merely
because this source default changed. Rebuild/review candidate packages, preserve the
old certificate material and profiles, explicitly apply a conventional certificate
migration, and verify/trust its new CA before browser Admin access. Do not reset the
vault or replace its installation ID to fix HTTPS. The new separate-profile Desktop
flow needs packaged Mac acceptance before calling the customer journey complete.
No claim of an audit, universal browser compatibility or live repair is made.
