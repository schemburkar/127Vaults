# Operator PQ challenge clock skew

Release run `48714287112` passed the coordinated build, server acceptance and
exact-source CodeQL checks, then deployed Cloudflare and failed protected
delivery verification with `Invalid operator PQ binding`. This was a partial
publication, not a completed release. Retain its packages and receipts.

The operator helper compared a server-issued five-minute expiry with a strict
local five-minute upper bound. A server clock ahead of the workstation by even
one second could reject a valid binding. A credential-free HTTPS HEAD observed
the admin server clock approximately one second ahead. A mocked one-second-lead
regression reproduced the same error before the fix.

`scripts/ops/admin-session.mjs` now allows up to 30 seconds of server clock lead
in the maximum-lifetime sanity check, taking one local time sample. Expired or
excessively future bindings still fail before signing. The server still enforces
its original five-minute, single-use expiry and session/browser binding. Origin,
account, key, purpose, challenge ID and exact shape checks remain mandatory.
No key, salt, nonce, signature framing or production server policy changed.

Fresh fixture keys and mocked HTTP exercise both enrollment and repeat login,
verify the resulting ML-DSA signatures, and reject expired, excessively future,
wrong-identity, wrong-purpose and malformed bindings. No customer email is sent.
The regression is included in the existing isolated PQ authentication script and
in the normal workspace test glob.

Verification: the regression failed before the fix; afterwards the focused PQ
suite passed 54 tests, extended suite passed 169, and coordinated-release/CodeQL
gate regressions passed 21. All ran offline with read-only source/dependencies,
an empty allowlisted environment and bounded scratch/resources. Receipts are
the PQ verification JSON files; private logs are `.tools/admin-clock-before.log`,
`admin-clock-after.log`, `admin-clock-extended.log` and
`admin-clock-release-checks.log` in that directory.

Reviewed `dev.ps1`, `scripts/dev.mjs`, `sites-publish.yml` and
`release-publish.yml`: launcher behavior and workflow arguments are unchanged.
JavaScript syntax and the affected publication entry points' PowerShell syntax
checks passed. Both publication paths keep the primary plus ML-DSA operator
gate. Redispatch the full 0.1.28 workflow from the new committed main source;
the prior attempt did not complete the release. A fresh run uses a distinct
release ID and content-addressed R2 objects, preserving the earlier candidate.
The workflow must repeat exact-source scans, package checks and delivery
verification; dispatch itself is not proof of success.
