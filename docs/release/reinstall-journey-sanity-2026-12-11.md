# Reinstall journey sanity — 2026-12-11

## Verified before a new build

Local workerd/D1 fixtures now seed the unchanged v0.1.27 encrypted passkey row format with fresh ES256 and RS256 credentials. Both complete real signature verification and the current PQ device session ceremony, then retire a server without a JSON upload, reject the original invitation and prior installer grant, generate a fresh grant, download and hash-check the fixture server artifact, activate a fresh installation, verify signed licence terms and initial online validation, retire that replacement again, and sign in again with the retained credential. These are synthetic retained credentials, not access to the customer's physical authenticator or hosted account.

One additional production gap was fixed: ordinary Manage retirement now rotates the original invitation credential as well as clearing generated grants. It uses the existing cryptographically random token helper and SHA-256 helper; failures propagate before saving. The link is stored inside the existing encrypted record and no email is sent. Idempotent retirement retries do not rotate again. Original expiry and seat limits remain unchanged. Retiring a binding cannot stop an offline server.

Targeted retirement checks: 9 passed, including expiry preservation, paid-server grants, concurrent activation, retirement-only revocation delivery and lost replacement state. Portal and launcher checks: 7 passed. Sites publication regressions: 13 passed. Worker and development launcher JavaScript syntax passed. The PowerShell launcher is covered by its regression test. Reviewed both publication workflows: commands, staging arguments and receipt requirements remain unchanged; the source is included by their existing source/build stages. No publication was run.

## Existing evidence and remaining acceptance

The earlier [HTTPS/native verification](browser-https-default-2026-12-11.md) covers conventional browser certificate verification on the Mac, hybrid native TLS and pinned CA verification, preserved strict PQ profiles, and separate Desktop installation profiles. New installations default to conventional P-384 CA/leaf chains; native transport retains hybrid PQ key exchange. Existing PQ certificate chains are not silently replaced. Browser compatibility is not universal support for PQ certificates, and trusting a private conventional CA still requires local user authorization.

This is not yet a completed packaged Mac journey. Before a public release, a private candidate must demonstrate fresh installer execution, initial online validation, native owner setup, CA enrollment in the actual browser, loopback customer Admin access, Desktop connection/profile selection, sign-in and an encrypted write/read round trip. Customer Admin must be opened on the server's loopback Admin URL (127.0.0.1:12781/admin/); LAN /admin intentionally rejects remote access. Exact-source CodeQL remains a release gate. The old Mac test installations have been removed; removal of two old System keychain CA entries still needs local administrator authentication, as recorded in the [cleanup ledger](mac-test-cleanup-2026-12-11.md).

No new packages were built, no hosted entitlement or real passkey was changed, and nothing was pushed or published during this verification.

Receipts (local, ignored): `.tools/verification/setup-2026-12-11/retained-passkey-journey.log`, `reinstall-retirement.log`, `journey-launcher.log`, `journey-sites-regression.log`.
