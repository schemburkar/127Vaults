# Previous fresh-install PQ gate (outstanding, outside the transport milestone)

The per-wrapper ML-KEM requirement is superseded. The existing symmetric
wrappers are retained: a fresh 256-bit account root is wrapped by a key derived
from Argon2id(password, fresh salt) and the independent 32-byte account secret
through domain-separated HKDF. A root-derived key wraps each random 256-bit
vault key; XChaCha20-Poly1305 authenticates the ciphertext and context.

## Root protection trace

- Setup: random root and vault keys are created in the Rust core. The server
  stores the wrapped root and vault envelopes, not plaintext encryption keys.
- Pairing: a surviving trusted device signs the bound approval with Ed25519
  and ML-DSA-65. The receiving profile also needs the account secret and password
  to unwrap the same root; approval alone cannot decrypt the stored root.
- Sync: protected sessions, ML-DSA operation/checkpoint proofs and hybrid TLS
  protect admission and transit. Vault ciphertext remains symmetrically encrypted.
- Native recovery: RecoverDevice is replacement pairing from a fresh profile,
  requiring a surviving trusted device plus the encryption credentials. All
  devices lost/offline-kit/admin-assisted recovery is NOT established as a
  supported production recovery path. In-memory model tests are not evidence
  that such a production endpoint exists.
- Backup restore: restoring server database/identity files restores ciphertext
  and transport/signing identity. The account password plus high-entropy secret
  are still needed. Plaintext user exports are outside the PQ profile.
- Manage/Admin: device/session/recovery codes and operator roles do not contain
  private-vault roots. Access-control checks cannot replace missing encryption
  credentials. Account replacement is not recovery of the previous vault root.

## Current verdict: blocked at fresh native owner bootstrap

Named target: LEGION5P Windows x64 native CLI/Desktop, local Node HTTPS server
with a fresh private ML-DSA identity and isolated PostgreSQL database. Initial
server identity is verifiable and an empty installation reports ownerRequired.
The shipping native Desktop's Create first owner account control opens
registrationUrl in the server-hosted web setup; native CLI has no first-owner
registration command. The native path does not create the initial root/account
itself. Seeding account rows through SQL or protocol unit fixtures would skip
this required step and cannot pass fresh install -> pairing -> sync -> recover.
This is a native bootstrap workflow limitation, not a demand to change public
browser certificates or password PAKE. No complete native supported-setup chain
is certified here. No excluded recovery path is counted as a passing recovery.

Exact-commit component tests and disposable target evidence are retained in
.tools/pqc-fresh-profile-verification.json and .tools/pqc-fresh-*.log. The core
restoration test uses fresh credentials and independent handle stores; it proves
item decryption from encrypted envelopes and rejects either wrong encryption
credential, but is not an end-to-end installed-client recovery claim. Existing
external-site passkey changes are untouched. No push, deployment or production
access is authorized.
