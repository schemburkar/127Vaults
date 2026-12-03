# Post-quantum readiness evidence (internal)

| Boundary | Current evidence | Acceptance gate |
| --- | --- | --- |
| Vault content and recovery | crates/crypto/src/ecf1.rs and private_vault.rs implement Argon2id and XChaCha20-Poly1305. ADR 0014 describes the password and per-user account secret unlocking the wrapped random root, which protects vault keys. ADR 0003 covers enrollment and recovery. scripts/ops/backup-envelope.mjs protects database backup envelopes with AES-256-GCM. | Retain symmetric encryption. Exercise old root unwrap, vault-key unwrap, recovery kit and identity/backup restore before a format change. |
| Vault authentication and signing | crates/crypto/src/opaque.rs uses Ristretto255 OPAQUE. apps/server/src/main.mjs and packages/sync bind devices and checkpoints to classical signatures. | OPAQUE needs an independently reviewed migration. Device, enrollment and offline sync need versioned trust, authenticated rotation and downgrade refusal. |
| Self-hosted HTTPS | apps/server/src/main.mjs serves TLS 1.2–1.3 behind relay ingress. Browser trust and native reqwest configuration are separate client dependencies. | A fresh instance must return the protected route's credential-free rejection, with trusted endpoint identity and observed TLS group. Record classical compatibility independently. |
| Public, Manage and Admin HTTPS | Parent-reported TLS 1.3 observations for 127vaults.com, manage.127vaults.com and admin.127vaults.com selected X25519MLKEM768 with classical ECDSA certificates. | Edge key agreement covers the measured connection. Certificate signatures, origin transport and application authentication require separate evidence. |
| Manage and Admin stored records | apps/public-intake/cloudflare/crypto.mjs implements symmetric Web Crypto record encryption. | Retain AES-256-GCM. Independently test wrapping-key custody, rotation and restore. |
| Manage authentication | apps/public-intake/cloudflare/customer-passkeys.mjs supports ES256 and RS256. | Preserve enrolled passkeys. Future signature support requires browsers and authenticators as well as a compatible verifier. |
| Admin authentication | apps/public-intake/cloudflare/cloud-admin.mjs checks an operator credential/session and optionally an upstream RS256 Access token. | Validate operator-session lifecycle separately from upstream identity-provider token and certificate support. |
| First-party issuer | apps/public-intake/cloudflare/crypto.mjs signs domain-separated payload bytes with Ed25519. license-validation.mjs and scripts/ops/issue-{self-hosted-license,license-revocation}.mjs identify the three purposes. | Verify ML-DSA across Worker and verifier runtimes with synthetic, unusable payloads. Before rollout, specify authenticated key rotation, algorithm/key ID binding, size limits, rollback protection and old/offline client semantics. |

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
| Native CLI trusted HTTP builder, locked reqwest/rustls, default groups | Selected X25519 (29). The test exercised the product client builder directly with the isolated installation CA. |
| Browser/PWA, packaged desktop and extension | Unverified against this instance. The native builder check covers only the tested code path. Browser testing still needs a browser profile with isolated CA trust. |
| Licence, revocation and validation | For each purpose, local workerd 1.20261012.1 signed fresh ML-DSA-65 fixture bytes with the opt-in flag. Node Web Crypto verified the signature and rejected modified payload and signature bytes. Node labels the API experimental. |

The issuer check exercises purpose-prefixed bytes with an invalid business payload. Production envelope parsing, key distribution, algorithm policy, client upgrade/offline behavior, hosted Worker configuration and FIPS module validation remain outside this evidence. Next, evaluate a maintained hybrid-capable TLS provider with the same native client fixture and its existing CA validation. Separately review a versioned issuer format and authenticated trust transition before changing signing or verification.
