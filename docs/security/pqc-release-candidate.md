# PQ release candidate gate

External-site stored credentials prefer ML-DSA-65 and permit ES256 by default.
The scoped external-site policy is independent of the disabled native picker,
disabled native OS credential creation and required Vault/Manage/Admin PQ proofs.
The former shared flag was traced through metadata, type declarations, extension
creation, popup/provider handoff, native storage and native CTAP registration.
Native CTAP registration now has its own disabled policy. Neither site options
nor stored metadata can enable that picker. Native persistence refuses to attach
a new classical credential to a login that already holds a PQ passkey.

## Release decision: blocked

The requested hybrid ML-KEM protection for vault keys is not implemented.
In crates/crypto/src/ecf1.rs, create_vault generates a random 32-byte vault key
and seals it under a root-derived HKDF key; unwrap_vault reverses that symmetric
envelope. crates/crypto/Cargo.toml includes ML-DSA but no ML-KEM dependency.
ML-KEM in the transport provider protects HTTPS, not this envelope. Symmetric
XChaCha20 encryption and ML-DSA sync signatures are not evidence of hybrid
ML-KEM key encapsulation. Manage/Admin proof checks cannot provide a key-wrap
property absent from the vault format.

Do not issue the proposed release claim. The candidate needs a reviewed,
versioned hybrid recipient-key envelope wired into actual pairing, sync and
recovery, explicit suite binding and fail-closed downgrade tests. A standalone
KEM round trip or a TLS observation cannot pass this gate. No new PQ vault-key
mode is advertised or enabled for existing installations; upgrades are unverified.
Public browser certificates, PQ PAKE and untested clients are outside this gate.

Targeted local checks use LEGION5P Windows x64, native Rust CLI/shared transport,
Node 24 and an isolated PostgreSQL fixture. Packaged MV3 passkey checks use
installed Edge and synthetic websites. Exact-commit results are retained under
.tools/pqc-rc-*.log and .tools/pqc-rc-verification.json. Fresh production-package
installation and the full requested release chain must not be inferred from
these component checks. No push, deployment, production account or live data
changes are authorized or performed.
