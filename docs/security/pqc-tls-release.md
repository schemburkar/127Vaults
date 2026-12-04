# Enforced hybrid TLS transport milestone

The target is Windows x64 127vaults native CLI, built from the recorded source
commit with default features, connecting directly to the Node 24 self-hosted
Vault HTTPS server and a disposable PostgreSQL 17 database on LEGION5P. There
is no TLS-terminating proxy. Native profiles pin the explicitly supplied
installation CA and verify the server installation ID. The default client and
server require TLS 1.3, X25519MLKEM768 and 256-bit cipher suites. Classical
passkey compatibility is unrelated; classical-tls is not enabled.

Run the existing fixture with its operation acceptance extension:

    node tests/internal/server/pqc-transport.mjs --operation

It provisions a synthetic account through the existing reviewed OPAQUE/WASM
fixture mechanism. That is test setup, not first-owner onboarding acceptance.
An isolated test namespace and OS-protected fresh signing identity are used.
The driver invokes the actual 127vaults executable and its unlock agent to
authenticate, create a vault and write an encrypted item. It shuts down the
agent, deletes only that fixture's local replicas, authenticates again and
reads/decrypts the item fetched from the server. The persisted item envelope
is checked for absence of its random plaintext secret.

Server TLS traces retain only selected ServerHello group IDs. Every observed
connection in the authenticated operation phase must select 4588
(X25519MLKEM768); an independent health probe is not substituted for this phase.
The same server is restarted at the same endpoint, with the same certificate
and database, offering only X25519. A classical-capable control verifies its
certificate and gets HTTP 200 with group 29. The control's traces are cleared
before the same native profile tries to authenticate. The shipping unlock
agent must reject TLS, including when a local offline cache exists. No
ServerHello may succeed for that attempt and stored item ciphertext must be
unchanged. The hybrid-only server's refusal of a classical-only client offer
is also retained, using the correct trusted CA.

One necessary production fix distinguishes failed TLS negotiation from
ordinary connection failure and prevents automatic offline-unlock fallback
from concealing a TLS rejection. No key exchange, authentication, certificate,
trust or encryption policy is weakened. The tested client binary SHA-256,
source SHA, setup, policies and positive/negative results are written to
.tools/pqc-tls-operation-verification.json. A dirty checkout is explicitly
labelled as rehearsal only. Receipts are not committed after the final run.

Permitted wording after a clean exact-commit pass:

127Vaults enforces hybrid post-quantum TLS on Windows x64 native CLI connecting
directly to the self-hosted Node 24 Vault server with a pinned installation CA.

This is transport readiness only. Publication, other TLS routes/proxies, other
clients/platforms, fresh onboarding, pairing, recovery, PQ password login and
vault-storage cryptography are outside this claim. Outstanding fresh-install
work remains in pqc-release-candidate.md and does not gate this milestone.
