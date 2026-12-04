# Vault-key delivery profile

The existing private-vault root is not transported with RSA, ECDH or another
classical public-key wrapper. No such root-delivery path exists to replace with
a hybrid KEM. The vetted X25519MLKEM768 provider is presently a TLS provider,
not an application root-exchange API. No application-level X25519 + ML-KEM
root exchange is implemented or claimed by this change.

## Root custody and binding

First setup generates a fresh random 256-bit root inside the reviewed Rust core.
Argon2id(password, fresh salt) and an independent 32-byte account secret feed
domain-separated HKDF; XChaCha20-Poly1305 wraps the root. Root-derived keys
wrap random 256-bit vault keys. Server registration stores only the encrypted
root and private directory. Symmetric wrapping is unchanged.

New native login verifies that the server's authentication binding contains
the installation ID pinned in the trusted profile, as well as the expected
origin and device. A mismatch is fatal and cannot silently unlock an offline
cache. The existing operator-channel CA/installation checks remain required;
a self-contained connection-file checksum is not authentication of its source.

During pairing, the trusted device signs the account, enrollment ID, recipient
ID/public key and expiry, with an independent mandatory ML-DSA proof when PQ
enrolled. It sends neither root bytes nor the account secret. The recipient
still supplies the account password and high-entropy secret to unwrap the
server's encrypted root locally, then establishes its own PQ signer before
protected vault access. Initial TLS is not being counted as an application KEM.

Supported recovery is replacement pairing using a surviving trusted PQ device
and the account encryption credentials. The acceptance revokes the lost second
device, erases that local profile, pairs a fresh recipient, and decrypts the
original item. It asserts that the persisted root envelope never changed.
Wrong account secrets cannot decrypt the local cache. All-devices-lost, lost
encryption-credential and selected-admin/offline-kit production recovery are
not supported or counted as passes; model-only recovery APIs are not wired
into the production lifecycle handler. Plaintext user exports are excluded.

Database and server-identity backups contain ciphertext and server credentials,
not client root keys or the account secret. Restoration does not remove the
root's password/secret requirement. Manage's browser recovery restores Manage
authority, not a self-hosted private-vault root. Admin/operator reset, invitation
and provisioning authority cannot derive the old root from role or session
credentials. These trust boundaries do not protect against arbitrary code
execution on an already unlocked client or disclosure of its encryption secrets.

## Acceptance

Run node tests/internal/server/pqc-transport.mjs --vault-keys.

On LEGION5P Windows x64 this reuses the verified direct TLS fixture with a fresh
PostgreSQL database, fresh installation/CA, operator-local bootstrap token, and
normal HTTPS first-owner registration using the reviewed WASM client protocol.
There are no account-table inserts in this mode. Account registration is driven
by the fixture, not the Desktop GUI. Native pairing, unlock, sync and item read
use the shipping CLI binary/agent and two clean native profiles; recovery
replaces the erased second profile with another fresh device identity.

Negatives cover wrong installation under a valid CA, wrong reviewed recipient,
reused approval, wrong account secret, and classical-only TLS without fallback.
PostgreSQL regressions additionally cover expired/reused approvals and refusal
of Ed25519-only approval by a registered PQ approver. A classical-only
application root-exchange suite cannot be negotiated: there is no application
public-key root-exchange endpoint. This is not a passing ML-KEM exchange test.

SHA-bound results are retained under .tools/pqc-vault-key-verification.json
and a per-SHA archive. Fresh server initialization/HTTP owner registration are
covered, not packaged installer or native first-owner GUI acceptance. Existing
public-certificate, PAKE, other-platform and complete installer workflows are
not broadened by this test. No legacy migration, production, push or deployment
is involved. The verified hybrid TLS and external-site passkey policies remain
unchanged.
