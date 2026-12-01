# Reinstall, replacement and review access

## Reinstall or recover the same installation

There is no reinstall count limit. Use the existing private invitation to download the latest eligible packages. Preserve the protected server identity, configuration, database volume or verified encrypted backup, backup key, signed license and client recovery material. Stop the previous running copy before restoring its replacement. Restore the same installation identity; use the original license and expiry. Do not initialize another identity to recover a database that belongs to the old installation. Verify the installation ID, license status and existing encrypted vault data before reconnecting clients. An expired invitation requires an owner-issued replacement link; it does not require a new trial.

The private page now keeps license/key downloads and recovery instructions visible for activated installations, including those offered an upgrade. First-install activation instructions are hidden after binding. A fresh database plus a replacement license cannot recover lost vault ciphertext or encryption keys.

## Lost server: replace it in Manage

1. Sign in to Manage and open Downloads and setup for the existing entitlement.
   Check the full current installation ID, choose **Replace server**, and confirm
   the old host is lost or retired. Installer-only and client download links
   cannot authorize retirement.
2. Manage archives the old signed licence and revocation, clears the active
   installation binding and disables previous installer, client-download and
   machine refresh grants. A retired machine credential can retrieve only its
   own signed revocation. Licence history is retained rather than deleted.
3. Generate a fresh setup link and run ordinary installation on the new or
   cleared computer. Do not supply a replacement UUID or replacement flags.
4. Normal activation signs a licence for exactly one new identity with the same
   expiry, plan, limits and major-version entitlement. The licence sequence
   increases; the original activation time is retained. Retries are idempotent;
   concurrent new identities cannot both claim the entitlement. Expired access
   is not renewed by replacing a server.
5. Retired IDs cannot activate again. Updated managed servers check at most every
   seven days and accept a signed 30-day offline allowance. Confirmed retirement
   or an expired allowance blocks writes and new users, retaining encrypted reads
   for export. Licence expiry and clock locks still apply. Old bundles need an
   update and installer rerun; retirement cannot change disconnected old software.
   A fresh server does not restore lost ciphertext or keys.

The earlier operator approval API remains for historical pending requests.
New Manage replacements do not create approval requests.

## Operator access and release review

The existing operator key is the only request-desk credential. It authorizes request review, release downloads and license replacement. No separate reviewer key or role is required; retired reviewer credentials are not accepted even if a stale Worker secret is retained.

**Review releases** now navigates to the dedicated `/releases` page in the admin site, using the existing one-hour operator session for metadata and downloads through `/api/access-admin/releases`. No key or customer bearer is placed in the URL, no additional sign-in is needed while the session is valid, and opening release review neither creates nor activates a trial. A missing or expired session requires signing in again on the request page. Customer invitation links retain their independent authentication and major-version entitlement. The customer trial page no longer contains operator-review behavior. The local separation is implemented; migration of the existing combined Cloudflare deployment is a later step.

## Experimental releases

Retaining older major catalogues is not an operational requirement during internal major-0 trial testing. The current major-0 package set replaces previous experimental packages. Before public v1, establish supported-major catalogue retention and publication checks as described in `version-scoped-downloads.md`.

## Verification

Run the relevant intake, Worker, website and publication tests before release.
Deployment identifiers, contact records, backup locations and live acceptance
receipts belong in private operator records, not this behavior guide.
