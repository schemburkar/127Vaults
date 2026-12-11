# CodeQL cryptographic-value review, 2026-12-11

Reviewed source: `1b32c74a62a0fddde3c2df0a9ddbc53bd504ae05`.
Scope: open Rust `rust/hard-coded-cryptographic-value` alerts 244–248.
This is focused source triage, not the pending independent authentication review.

## Decisions

| Alert | Source | Decision and source evidence |
| --- | --- | --- |
| [244](https://github.com/schemburkar/127Vaults/security/code-scanning/244) | `apps/cli/src/device_transport_tests.rs`, `pq_passkeys_survive_encrypted_offline_storage_and_stay_redacted` | False positive. The module is included only under `cfg(test)` in `apps/cli/src/client.rs`. The passkey secret passed to `passkey_save_into` comes from `vaults_crypto::passkey::generate_seed().unwrap()`, then canonical base64url encoding in a zeroizing string. Credential IDs use `OsRng.try_fill_bytes(...).unwrap()`. The empty password in the preceding synthetic item is an intentional passkey-only item field, not an encryption key or account credential. Neither source nor production contains a fixed passkey private key in this flow. |
| [245](https://github.com/schemburkar/127Vaults/security/code-scanning/245) | `crates/crypto/src/ecf1.rs`, `wrap_device_seed` | False positive. `127Vaults/ECF1/root-subkeys` is the public HKDF-SHA256 extraction salt/domain, used with a secret random account root as input key material. It is not the Argon2 password salt or a secret. HKDF expansion additionally binds the device-signing purpose/suite/version label and the tenant/account/device/revision context. A fixed public HKDF salt for high-entropy input does not introduce password dictionary reuse. |
| [246](https://github.com/schemburkar/127Vaults/security/code-scanning/246) | `crates/crypto/src/ecf1.rs`, `open_device_signer` | False positive. This is the matching read-side HKDF domain from alert 245. Reproducing the public derivation domain is required to unwrap existing signing envelopes. Scope and epoch checks precede opening; AEAD authentication and the derived public-key comparison reject altered envelopes and wrong key pins. |
| [247](https://github.com/schemburkar/127Vaults/security/code-scanning/247) | `apps/cli/src/client/pqc.rs`, `native_enrollment_persists_before_enforcement_and_restores_the_same_key` | False positive. The function is in `cfg(test)`. The `[0; 64]` allocation is overwritten by `get_test_entropy(&mut credentials)` before either half reaches `create_root`. That helper calls `rand_core::OsRng.fill_bytes`, which stops the test by panicking if entropy acquisition fails. The Ed25519 fixture seed is likewise overwritten before use. The initial zeros are allocation state, not the credentials used by the round trip. |
| [248](https://github.com/schemburkar/127Vaults/security/code-scanning/248) | `crates/crypto/src/ecf1.rs`, `wrap_device_seed` | False positive. `seal(..., &[0; 16], 0, 0, 0, ...)` writes the unused password-KDF salt/parameter fields of the purpose-6 signing envelope. `seal_with_nonce` only serializes these fields into authenticated header bytes; it does not use this field to derive the device wrapping key. The key was already derived from the random root and scoped HKDF context. `seal` generates a fresh 24-byte XChaCha20 nonce through `fill` for every encryption. Replacing this public placeholder with randomness would not strengthen the key or nonce. |

## Key, salt and nonce trace

`Core::create_root` generates both a fresh password-KDF salt and a random root
using `fill`. `derive_root` uses Argon2id with that salt and then HKDF with the
account secret. These password inputs and salt are separate from the public
root-subkey HKDF domain described above. `Core::create_device_signer` generates
a fresh 32-byte ML-DSA seed through `fill` and wraps it without exporting it
through the core ABI. `wrap_device_seed` obtains a fresh context revision from
`random_revision`, derives a wrapping key from the secret root, and calls `seal`.
The existing `fill` helper maps OS entropy failure to `EntropyUnavailable`;
callers propagate the error. Revision generation and HKDF expansion errors also
propagate. `seal` obtains its nonce independently and fails before sealing if
entropy fails. No constant here replaces a production key, password-KDF salt,
device seed or AEAD nonce. The existing protocol bytes must be preserved.

## Verification and release impact

No production crypto, test credential, format, launcher, workflow command,
publication configuration or gate policy needs changing for these findings.
Keep production cryptography in CodeQL coverage. Resolve only these five alerts
as false positives with this source evidence; do not suppress the query or relax
the zero-open-findings release gate.

Reviewed `dev.ps1`, `scripts/dev.mjs`, `.github/workflows/sites-publish.yml` and
`.github/workflows/release-publish.yml`: documentation/receipt changes have no
runtime or publication-command impact. The existing isolated PQ authentication
regression suite passed all 40 tests, and the isolated CodeQL gate regression
passed its exact-source, missing-language, failed-analysis and open-alert checks
(one test). The PQ receipt is retained in
`pqc-authentication-verification.json`; local logs are in
`.tools/codeql-review-pqc-2026-12-11.log` and
`.tools/codeql-review-gate-test-2026-12-11.log`.
Both runs used offline read-only containers with empty allowlisted environments,
bounded scratch, CPU, memory, process, file-size and wall-clock limits.
No native crypto implementation changed; this pass did not rerun the Rust suite.
After committing
and pushing this review, require successful analyses for all four configured
languages at the new exact source commit and zero open main-branch findings
before dispatching release publication. The publication workflow must repeat
that gate and the full package, installer, backup/restore and delivery checks.

Independent authentication review, production provider qualification and the
broader PQ limitations remain outside this focused triage. No new independent
review approval is asserted.
