# Local server administration

Open `/admin/` on the server computer. Same-computer installs use the vault HTTPS address. Fresh LAN and Tailscale installs use `https://127.0.0.1:12781/admin/` with the installation CA trusted. The household vault address serves enrollment and vault access and returns `local_only` for admin routes. Share the private invitation link from Admin with the recipient. It uses the household vault address.

Admin uses its own operator credentials, cookie, and session. It shares the server process and database connection for health and account metadata. The private-network Admin listener is published only on host loopback and serves only Admin routes and their branding assets. Existing private-network installations keep their existing endpoints during normal upgrades.

## Set up a local operator

In the standalone installer, select **Server** and choose local administration. Choose a unique operator password separate from your vault password. For source and manual bundle installs, create an operator file in the private runtime directory. The first operator must be an owner. The generator writes a scrypt salt and hash and refuses to overwrite an existing file.

```powershell
$operatorFile = Join-Path $env:VAULTS_TLS_DIR 'runtime/admin-operators.json'
$securePassword = Read-Host 'New admin operator password' -AsSecureString
$env:VAULTS_ADMIN_SETUP_PASSWORD = [System.Net.NetworkCredential]::new('', $securePassword).Password
node server.mjs admin init localowner $operatorFile
Remove-Item Env:VAULTS_ADMIN_SETUP_PASSWORD
```

Restart the container so it loads the file, then open the Admin address for your installation with the local CA trusted. In `pnpm mvp:dev`, use `https://127.0.0.1:12780/admin/`. If no operator file exists, the admin sign-in API returns `admin_not_configured`; the vault client remains available.

The file format allows multiple operators with `owner` or `admin` roles. Additional entries must use unique names and the same salt/hash format. For now, these roles authorize this separate local operator console, including its management writes. Schema 7 supports multiple server owners, admins and users. Existing schema 6 is frozen and needs an explicit backed-up migration. The [management contract](../architecture/internal-admin-management.md) defines permissions, fresh authentication, last-owner protection and recipient acceptance.

## Admin workspace

- **Overview** shows API and database health, schema version, active accounts and devices, and the installed license with seat usage and expiry. The review queue links to sign-in restrictions, invitations, device credential issues and backup status.
- **Insights** shows daily account creation, device registrations, and distinct accounts signing in over the last 14 complete days (UTC). Sign-in totals come from retained online sessions and can undercount activity when session records are absent. The status list opens filtered views for pending enrollment, suspended or restricted accounts, and device issues. Database storage covers the vault schema's tables and indexes in PostgreSQL. Insights are available to signed-in local operators and contain aggregate counts and sizes.
- **Users** supports search and filtering by role, enrollment status and sign-in restriction. Account details distinguish temporary delays from locks and show the retry time for delays. Operators can clear a restriction or suspend and reactivate an account with fresh password confirmation. Account details link to the account’s device inventory.
- **Invitations:** Search recipients by email, inviter username or invitation record ID; filter pending, expired, revoked or redeemed recipients. One record can have multiple recipients. Redemption takes precedence over subsequent expiry/revocation. Details show only internal IDs and timestamps; activation links, bearer tokens and verification codes are excluded. Create and revoke invitations through a fresh-password confirmation. Distribution and resend remain explicit operator actions outside the console.
- **Roles & ownership:** Owners grant/revoke admin roles, request recipient ownership acceptance, cancel pending requests and demote owners while retaining at least one active owner. Account roles and local console operators remain distinct.
- **Devices:** Search all devices by device ID, username or account name; filter by lifecycle status, protection and credential state. Inspect full device/account IDs, credential state, creation and revocation/replacement timestamps. Device details show the last sign-in from retained session records and count current sessions at the time of the directory refresh. The sign-in timestamp records session creation. An account-specific inventory can be cleared with **All accounts**. Fresh-password device revocation is supported; an admin cannot target an owner. Offline copies are not remotely erased.
- **Backups** shows the last recorded verified database backup and isolated restore rehearsal for the installation. An absent or unreadable receipt leaves that date unconfirmed. Backups and restore still use the operator runbook.
- **Cloud backups** in Backups shows the last successful upload and snapshot ID, with links to one-time backup, daily scheduling, and guided restore. Configure your Amazon S3 or Azure Blob Storage remote on the server. Keep the matching recovery key separate from the cloud copy. [Cloud backup and recovery runbook](../release/server-test-install.md#amazon-s3-and-azure-blob-backups)
- **Maintenance & updates** links server health information to task-specific instructions for immediate and scheduled backups, restore rehearsal, HTTPS renewal, upgrade preview, and recovery. Copy the maintenance command into a terminal on the server. The existing wizard runs the selected task and asks for confirmation on the host.
- **Audit** shows up to 100 recent actions matching the selected outcome. The console shows actor and target IDs. The redacted JSON download includes only the displayed action names, outcomes and timestamps.
- **Settings** shows when the HTTPS certificate expires, whether enrollment email and subscription refresh are configured, and how many local operator accounts are loaded. Configuration changes use the server host and operator runbook.
- **Subscription** shows the installed license, seat usage, and validation status, with a link to Manage for account and subscription changes.

Pass `--admin-status-dir <installation-identity>/output` to the existing `node server.mjs database backup` and `node server.mjs database rehearse` commands to record successful operations for the console. Use the `output` directory inside the identity folder named by `VAULTS_TLS_DIR`. The server reads the receipts on refresh. The dates concern database backup and restoration. Keep the server identity backup and recovery key in their own protected locations, and confirm the backup file is still available. [Backup and recovery runbook](../release/server-test-install.md)

Operator sessions are memory-only and expire after 30 minutes or on server restart. The cookie is Secure, HttpOnly and SameSite=Strict. Sign-out requires a matching Origin and CSRF token. Management actions require an exact Origin, the operator session CSRF token and fresh password confirmation. Accepted and denied authenticated actions are audited without credentials or vault data. Authentication attempts have a short local rate limit.

Sign-in preserves the operator name after a failed attempt and clears the password. The password visibility button and Caps Lock hint help correct entry mistakes. When the server supplies a retry delay, the sign-in button shows a countdown and becomes available when that delay ends. A request is bounded to 15 seconds; unreachable servers and incompatible responses receive clear recovery guidance.

Pages load on demand. Sort accounts by creation time or username, devices by creation time or account, and invitations by creation time, expiration or recipient email. Search applies the selected filters and order together. Clearing filters preserves your sort order and page size. Top controls can jump directly to a page; previous/next navigation is also available below the results.

Start an invitation from Users or Invitations. Account, device, and invitation details group available changes under **Manage access**. Closing a successful confirmation refreshes the current page with its filters intact.

**Refresh** checks the current section; failed refreshes label retained results as out of date and offer **Try again**. An expired session clears displayed directory data and returns to sign-in with an explanation. A failed sign-out leaves the console visible and says sign-out was not confirmed. The header shows session time remaining and the server address is visible in the console and sign-in screen.

Navigation supports section links such as `/admin/#users`, keyboard focus and a skip-to-content link. Narrow screens display labeled account/device cards. Details use a native modal dialog with Escape, restored keyboard focus and an ID copy action with a manual-copy fallback.

### Local browser regression

Run `pnpm --filter @127vaults/server test:admin:browser` with Playwright installed, or set `VAULTS_PLAYWRIGHT_MODULE` to a local Playwright module path. It launches headless Edge by default; `VAULTS_BROWSER_CHANNEL` can select another installed Chromium channel. Set `VAULTS_ADMIN_SCREENSHOTS` to an output directory for screenshots. The script bridges synthetic HTTPS browser requests to the real handler with disposable operator credentials and 137 synthetic accounts/devices; it never reads `.env`, operator files, or a live database.

Run `pnpm --filter @127vaults/server test:admin:database` for the actual PostgreSQL queries. It uses the cached PostgreSQL 17 image in a new, loopback-only container with in-memory storage and removes it afterward. Pass `--docker` to use Docker instead of Podman. The test covers every page, tied creation timestamps, literal wildcard text, case-insensitive search, status/role/protection filters, account-scoped devices, stale-page clamping, multi-recipient invitations and recipient-state precedence.

In hot-reload development, port `12781` is the internal backend transport, not a separate admin site. Direct browser requests to that port fail the configured Host check with `forbidden`. Use `https://127.0.0.1:12780/admin/` through the same proxy as the vault app.

Open a terminal in the installed server bundle on the host. For the maintenance menu, run `.\install.ps1 maintain` in Windows PowerShell or `sh ./install.sh maintain` on Linux or macOS. Maintenance & updates shows a command for each task. Use `recover local` or `recover cloud` with the same launcher in a fresh bundle to recover while Server Admin is unavailable. Add `--docker` to select Docker directly or choose the engine in the wizard.
