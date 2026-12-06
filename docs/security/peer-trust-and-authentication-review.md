# Peer trust and authentication admission

## Initial peer keys

A self-signed ML-DSA enrollment certificate proves possession. Its Ed25519
signature does not establish a post-quantum first-contact identity. The web and
native verifiers now require an independently established first-generation PQ
anchor before admitting that peer's certificate chain or operations. Subsequent
generations require the predecessor's ML-DSA signature and new-key possession.
An existing pin cannot be silently replaced. Strict PQ clients reject a classical
first operation, not only a downgrade later in the history.

The initial anchor is an eight-field, bounded public JSON record containing
version, purpose, exact HTTPS origin, installation UUID, device UUID, Ed25519
key, ML-DSA-65 key and generation. Its SHA-256 fingerprint covers the sorted
canonical JSON bytes, including the public protocol label. This is a digest of
public data, not a key derivation or a secret. No root key, private signing key,
password or account secret enters the record. Existing cryptographic helpers
continue to perform all signatures. No new cryptographic primitive is added.

On an unlocked, PQ-enrolled native device:

```text
127vaults device trust-export --output device-a-public.json --config-dir PROFILE_A
127vaults device trust-import --file device-a-public.json --fingerprint FULL_64_HEX_VALUE --config-dir PROFILE_B
```

The source prints its full fingerprint. Compare it independently with the
intended device (for example, a direct in-person comparison). Downloading both
the record and its fingerprint from the same untrusted server is not sufficient.
Exchange anchors in both directions before both devices write. The web client
has equivalent export/import controls in Settings → Devices. An exported record
does not authorize login, pairing, vault membership or root-key recovery.

Input is capped at 6,000 bytes before parsing. Native import rejects duplicate or
unknown fields through its strict typed decoder. Keys are canonical base64url
with fixed decoded sizes; identities, origin and installation are validated.
Existing anchors are bounded to 500 devices and persist in the local profile,
separate from server-supplied histories. Neither a cached classical introduction
nor the latest downloaded certificate is promoted into initial trust. The web
profile stores anchors with its device identity; native profiles use atomic
`peer-trust.json`. OS/profile tampering and compromised delivered browser code
remain client trust boundaries. A clean/recovered profile needs new independent
anchor verification. New exports currently introduce generation one; existing
signed chains verify later generations. There is no automatic anchor reset or
silent compatibility retry.

Successful account/device authentication can leave sync waiting for a peer
anchor. The native agent reports `sync.peerTrustRequired`; the web client opens
the peer settings. Unverified peer history is not installed as a verified replica.
This lets the user perform the separate anchor-import ceremony without treating
a sync acceptance failure as a failed password login or an offline fallback.

The setup profile's installation CA and installation identity still have to come
from the trusted operator channel. This peer mechanism does not upgrade public
Web PKI, an email provider, OPAQUE's Ristretto255 exchange or software signing.
See the path inventory before making a broader claim.

## Authentication review gate

The existing ADR-0020 and OPAQUE feasibility evidence require independent
cryptographic/application review. No such approval of the current composition
has been found. This change does not manufacture that approval or treat tests,
CodeQL or an implementation review as its equivalent.

`authentication-review.json` therefore records **pending**. The standard package
and site publication workflows, and direct `release-set.ps1 publish`, fail closed
before publication without an approved record. Internal builds, plans and local
tests remain possible. The gate is intentionally distinct from the exact-source
CodeQL gate, which remains required as well. No workflow is dispatched here.

The reviewer must evaluate the two-secret OPAQUE composition and exact dependency
graph, Argon2id/entropy/failure boundaries, credential and origin/installation
binding, provisional versus fully device-authenticated sessions, enrollment,
revocation/recovery/rotation, peer introduction and signed sync, and portal
primary/PQ factors and owned backend channels. Non-PQ PAKE, provider dependencies
and client-code/update trust must be explicit limits in their report.

Prepare the exact source subject using:

```text
node scripts/release/authentication-review.mjs subject SOURCE_SHA
```

The deterministic digest covers tracked source bytes in the script's explicit
scope, including the Rust core/protocol/bridge, native client, web client,
server, portal authentication code, shared protocol packages, Cargo lock and
the shipped authentication WASM. Store the independent report under
`docs/security/reviews/`, record the reviewer/organization, subject digest and
report SHA-256, and resolve the findings before setting status to approved.
The gate loads both record and report from the release commit, not an untracked
local file. Changing reviewed source invalidates the digest. A later documentation
commit may retain approval only when those reviewed bytes have not changed.
Tracked changes or untracked authentication helpers in the publication checkout
also fail the gate, preventing a historical approval from covering locally
modified code that a publication stages.
This record is an owner-maintained attestation and relies on repository review
and source control; it is not a new reviewer PKI or audit certification.

```text
node scripts/release/authentication-review.mjs verify SOURCE_SHA RECEIPT.json
```

Review by a qualified reviewer separate from the implementation author remains
the unresolved admission requirement. This does not require inventing a
certification or treating an automated scan as an independent review.
Local implementation and test evidence cannot close it. Historical internal-MVP
approvals are not promoted into approval of this current source.

## Maintained lifecycle inventory

[pqc-path-inventory.json](pqc-path-inventory.json) is the authoritative inventory.
Each path records its protection, trust boundary, code, evidence, status and
permitted claim. `pnpm check:security-inventory` checks required categories,
unique IDs, allowed states and that every referenced source/evidence file exists.
It is a consistency check, not an independent security review or runtime test.

| Area | Included | Explicit limits |
| --- | --- | --- |
| Sharing | Private vault keys and explicitly anchored peer operations | No complete cross-account recipient-key sharing claim |
| Recovery | Surviving approved device plus encryption credentials; separate portal recovery | No all-devices-lost/offline-kit or admin-derived root recovery |
| Exports | Explicit local plaintext export | Exported secrets have no PQ or other cryptographic protection |
| Backups | Symmetric encrypted server data/identity backups and encrypted replicas | Backup-key custody and operator trust; a replica is not full disaster recovery; D1 SQL exports retain readable metadata and have no whole-file backup envelope or qualified portal disaster-recovery claim |
| Software updates | Source/checksum provenance and separate ML-DSA licence signatures | No end-to-end PQ executable-update signature chain; provider/OS signing trust remains |

Update the inventory when a route, crypto format, recovery authority, sharing
protocol, export format or release/update trust mechanism changes. A unit/model
API is never sufficient to relabel an excluded path as a qualified production
workflow. Earlier portal qualification remains specific to its named local setup
and provider fixtures; it is not live-provider infrastructure qualification.
