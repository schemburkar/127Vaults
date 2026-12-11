# Manage and Admin application protection

## Enforced boundaries

Every privileged `/api/access-admin/` route requires an unexpired operator
session and an active ML-DSA-65 device credential bound to that exact session.
This covers access requests, approval, licence lifecycle, billing, coupons,
private release metadata/downloads and the manual-mail view. Primary sign-in,
logout and the bounded device ceremonies are the authentication endpoints,
not alternate privileged operation routes. A raw operator bearer token cannot
authorize an operation. Admin does not honor the classical-device compatibility
switch. Removed or revoked keys are checked on each request.

Cloud-tenant commands first pass that workspace gate, then retain the named
Access identity, MFA, operator-session and named PQ-device checks. Workspace
and named Cloud proof cookies have distinct names and authenticated contexts;
neither overwrites or substitutes for the other. Revoking workspace access
also blocks Cloud commands. Access's provider signature remains a separate
classical trust boundary.

Manage's protected email-account session retains its PQ gate. Both portals
support explicit self-revocation using a fresh purpose-bound ML-DSA proof.
Recovery needs recent primary authentication, the independent random 256-bit
recovery code and possession of a fresh PQ identity. It replaces the code and
revokes prior identities. Regular sign-in automatically proves possession of a new
PQ browser key after recent primary authentication and does not revoke existing
devices. Saving a recovery code is optional. Operators can explicitly set
`sites.requireTrustedDevice: true` for the stricter policy: new devices then need
recovery or a one-use approval signed by an existing trusted device. The default
primary-authenticated enrollment policy makes primary authentication the trust
root; automatic PQ proof is not an independent second factor. The initial Admin credential is supplied
through the existing trusted operator setup channel. Initial Manage identity
is established through its documented email/passkey primary authentication;
this is not a claim of a PQ email provider or PQ first-contact Web PKI.

The retained file-backed Node trial server is not a supported PQ Admin runtime.
Its Admin endpoints are unavailable by default. Its old operator API requires
the explicit `PUBLIC_CLASSICAL_ADMIN_AUTH=1` compatibility setting (and the
existing explicit trial-server enablement). Compatibility tests opt into that
mode; it cannot be mistaken for the protected Worker Admin profile.

## Owned backend connections

The Admin-to-Cloud-management and Manage-to-customer-directory legs use the
existing independently provisioned 32-byte service secrets as symmetric
application-channel keys. They are not sent as bearer tokens. Existing Web
Crypto HKDF/AES-256-GCM helpers are shared with the server rather than copied
into separate cryptographic implementations. HKDF's public salt is unchanged;
public service, direction and route labels separate request and response keys.
Every encryption uses fresh system-random 96-bit GCM nonces; every request has
an independent random 256-bit identifier. Entropy/derivation failures throw
before sending or executing an operation.

The encrypted request binds service, route, operator, identifier and a 30-second
lifetime. The response authenticates the same identifier, service and route.
Strict shapes and size limits precede cryptographic parsing. PostgreSQL's
`cloud.portal_channel_nonces` reserves identifiers atomically before execution,
so concurrent or restarted handlers cannot execute a captured request twice.
Database-time expiry checks and a serialized per-service clock high-water mark
ensure that clock skew, rollback or expiry cleanup cannot reopen a captured
request. Only the restricted management role receives the necessary table
permissions. Plaintext requests,
old bearer requests, wrong keys, altered routes and plaintext responses fail
closed; no compatibility retry is provided. The owned HTTPS listeners reuse
the hybrid-only TLS 1.3 policy and 256-bit cipher suites.

This is symmetric authenticated application protection, not an application
ML-KEM exchange. The 256-bit secrets must be provisioned through the trusted
operator channel. Access service credentials remain additional access controls;
they do not replace the application's encrypted/authenticated message.

## Operational clients

Release delivery and site verification use the same primary/PQ ceremonies.
Their ML-DSA private identity and recovery code are stored in
`secretsDirectory/admin-pqc-device.json`, inside the existing restricted
directory, never in source, browser code, logs or receipts. An existing account
uses its registered identity for repeat logins. New enrollment after primary
authentication is automatic by default. Under explicit strict policy, a new
identity requires recovery or an existing trusted device’s approval. Network retries cover initial primary sign-in and reads only, never
one-use completion. Browser and automation devices share the Admin policy;
provision the operational device through the primary and PQ enrollment process.
For strict-policy browser enrollment, save the browser’s public JSON request,
review it with `node scripts/ops/approve-admin-browser.mjs --request REQUEST.json`,
then add `--confirm --output PRIVATE-APPROVAL.json` on the existing trusted
runner. Paste its one-use token into that browser within five minutes. The
grant binds the exact key, origin and account, requires runner PQ proof and
new-browser PQ possession, and does not revoke the runner.

## Qualification

Run `pnpm test:pqc-portals` with `VAULTS_PLAYWRIGHT_MODULE` pointing to the
installed Playwright package and `OPENSSL_BIN` to the maintained OpenSSL binary.
The command always creates fresh disposable PostgreSQL, D1/R2 state, CA, service
secrets and clean Edge profiles. It does not load deployment configuration.

Named setup: LEGION5P Windows x64, Edge 158, Node 24.20, the maintained local
workerd runtime and PostgreSQL 17. Three distinct loopback HTTPS site origins
and two real Node HTTPS backends use hybrid-only key exchange. The browser
trusts only the generated leaf's exact SPKI in these clean test profiles; Node
clients verify the disposable CA and hostname. CDP records the group on actual
browser operations, and backend client sockets record their negotiated group.

Workspace and named Cloud recovery codes have distinct labels and download names.
The production UI completes initial enrollment, repeated protected actions,
recovery, old-session rejection and explicit self-revocation for both portals.
Cloud's named Access/PQ enrollment and recovery are exercised too. Admin
approval, billing-plan/coupon reads and coupon creation/revocation, release metadata,
tenant provisioning/listing, encrypted bootstrap-token delivery and seat changes,
Manage directory reads, installation activation and licence signature
verification use normal production handlers. Negative checks cover missing
PQ proof across Admin route families, transferred sessions, expired/reused
proofs and recovery codes, revoked identities, backend request replay across
handler restart, database clock rollback, tampering/wrong service/keys and classical-only TLS rejection
under valid certificate trust. Receipts are retained under
`.tools/portal-qualification/` and archived against the final source SHA.

The Access issuer/JWK/MFA session and billing provider are local fixtures that
exercise the production verifiers and HTTP adapters. Email is local capture.
No live Access tenant, payment provider, email account or production deployment
is exercised. Cloudflare D1/R2 service bindings, public browser certificates,
email and payment-provider infrastructure remain provider trust boundaries;
these tests do not qualify their internal TLS legs or claim PQ certificates.
Proxy/tunnel routes and additional platforms are outside this named profile.

The overlay change is for fresh disposable Cloud databases. No legacy database
migration or deletion of an existing installation is performed by qualification.
