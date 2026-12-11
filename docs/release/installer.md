# 127Vaults installer

## Everyday commands and guided setup

Run without arguments for guided setup. On a computer with a recorded server,
the first menu offers **Manage this server**, **Install apps**, **Connect to a
server**, and **Update installed apps**. Management needs no setup link. On a new
computer, choose whether to host a server or join one before selecting apps.

`install` installs or updates packages using a private Manage setup link.
`join` installs clients using both the administrator's public connection file
and a separate private client download link. Links are entered at hidden prompts.
`server setup` resumes local administration, CA trust, the first vault owner,
then optional SMTP for inviting additional users. The local administrator and
vault owner are separate accounts. `server status`, `server start`, and
`server list` use local state/discovery without downloading packages.

Windows PowerShell examples:

```powershell
.\127vaults-install.exe install --components server,desktop --network local
.\127vaults-install.exe join --components desktop --connection-file "$HOME\Downloads\server.127vaults-server"
.\127vaults-install.exe server setup
.\127vaults-install.exe server network lan --address 192.168.1.20
```

Linux/macOS Terminal examples:

```sh
./127vaults-install install --components server,desktop --network local
./127vaults-install join --components desktop --connection-file "$HOME/Downloads/server.127vaults-server"
./127vaults-install server status
./127vaults-install server network tailscale
./127vaults-install server network local
```

Use the archive matching your operating system and CPU. Windows uses `.exe` in
PowerShell and Docker Desktop's WSL2 backend; macOS uses Docker Desktop with its
host permission prompts; Linux needs Docker/Podman accessible to the invoking
user and may need `chmod +x ./127vaults-install`. Package availability is checked
against the entitled catalogue. Use quotes around paths containing spaces.

`--network local|lan|tailscale` configures a fresh server. For an existing server,
use `server network MODE`. LAN needs this host's private IPv4 address, supplied
with `--address` or prompted interactively. Tailscale must already be installed
and signed in on the host. Adding an access mode retains existing listeners.
CA/browser trust remains a separate action on each client.

`--help` shows common options; `install --help`, `join --help`, and
`server network --help` give task-specific examples. `--help-advanced` shows
recovery options and legacy compatibility flags. Existing `--local-server`,
`--endpoint`, `--tailscale`, and `--plan` automation continues to work.

### Nonsecret configuration and previews

```json
{
  "schemaVersion": 1,
  "components": ["server", "desktop"],
  "network": "lan",
  "address": "192.168.1.20",
  "engine": "docker"
}
```

Pass this file with `install --config ./install.json --dry-run` (prefix the
executable as in the platform examples). JSON is limited to 64 KiB, rejects
unknown fields and requires schema version 1. Optional fields are documented in
advanced help. Command-line fields override matching file settings. Relative
paths in JSON resolve from its directory; command-line paths resolve from the
working directory. Windows JSON paths need forward slashes or escaped backslashes.

Never store private links, tokens, passwords or confirmation flags in this file.
Unattended installations use `--yes`, explicit components, and a setup link
provided by the deployment tool through `VAULTS_INSTALL_SETUP_LINK`. Operating
system approvals and account passwords still require their normal handling.
Ambient setup-link environment variables are ignored for `server` commands.

Install previews can contact the download service for package eligibility, but
do not install or activate packages. `server network lan --address 192.168.1.20
--dry-run` only reads saved installation state: it does not acquire an installer
lock, contact the engine, or verify network readiness. A preview does not prove
that the host is ready for the actual operation.

For the internal Intel Mac server test, install and start Docker Desktop first
and confirm that `docker info` and `docker compose version` work in Terminal.
Run `./127vaults-install --components server --engine docker` with a fresh test setup
link. This uses the existing Linux amd64 server package. Connect the separately
built development desktop app to the resulting server.

`127vaults-install` is a standalone Rust app with its own version, independent of downloaded server and client versions. Component selection happens before prerequisite work. No Rust, Node, pnpm or checkout is needed to start it.

## Replace a lost server in Manage

In Manage, open Downloads and setup for the existing entitlement. It shows the
current installation ID. Choose **Replace server** and confirm that the old
server is lost or retired. Manage retains its signed licence and revocation in
history, clears the active binding, and invalidates old installer grants,
client download links and machine refresh credentials.

Generate a new setup link and run the installer normally on the new or cleared
computer. No replacement argument, new UUID pasted into Manage, second trial,
or central administrator approval is needed. Ordinary activation binds the
existing entitlement to the new server, preserving expiry, limits and original
activation time. Interrupted activation can retry with the same new identity.
The retired server ID cannot be activated again.

A fresh installation starts empty; licence replacement does not recover vault
data. Updated managed servers check status at most once every seven days. Signed
validation permits 30 days offline; outages cannot extend that allowance. A
confirmed retirement or expired offline allowance blocks writes and new users,
preserving authenticated encrypted reads for export. Existing licence expiry
and clock locks still apply. Old servers need the updated bundle and an installer
rerun to configure checks; recording retirement alone cannot change old software.
Existing installations are not erased by the installer. The retired
`--replace-lost-server` and `--prepare-replacement` arguments are hidden from help
and only explain the Manage workflow; they perform no installation changes.

Sign in to Manage, open **Downloads and license** for your paid order or approved trial, download the Windows x64 or Linux x64 installer, verify its SHA-256, and extract it. Choose **Copy setup link**, then run the installer and paste the link into its hidden prompt. Paid customers generate their own setup link after payment confirmation. Each link is private.

In Manage, generate a setup link once, then copy the displayed link. The same link stays visible across signed-in devices, including after expiry. Generate a replacement only when needed.

After installing a server, reopen the installer and choose **Manage the server already installed on this computer**. **Finish local setup** configures local administration or generates a first-owner code while enrollment is open. Status and startup are also available. These actions use the recorded server and existing license without a Manage link. Use a Manage link for authorized package downloads or license activation.

For automation, use `VAULTS_INSTALL_SETUP_LINK` in the process environment or `--setup-link`. The older `VAULTS_INSTALL_INVITATION` environment variable and `--invitation` option remain accepted. The installer keeps the link credential in memory and sends it only as an authorization header.

```powershell
.\127vaults-install.exe
.\127vaults-install.exe --components server,desktop,extension,pwa --plan
.\127vaults-install.exe --components server --yes
```

```sh
./127vaults-install
./127vaults-install --components cli,extension --yes
./127vaults-install --components pwa --server-url https://your-private-server
```

Use `--directory PATH` to choose the installation state/package location. Keep it stable: later runs fetch the current entitled catalogue, compare artifact digests, and detect the recorded installations. The default is the operating system's local data folder under `127Vaults/installer`. A lock excludes concurrent installers. A stale lock requires inspecting the interrupted operation before manually removing it. State is atomically saved after each component; a failed initial server setup can resume from its recorded bundle. A half-completed server upgrade preserves both bundles and the prior receipt and requires inspection before retrying. No database volume or private identity is deleted.

The API uses the existing invitation's authentication, entitlement, pinned issuer, major-version routing and expiry rules. It does not create a new trial on download or upgrade. Fresh activation uses the UUID reported by the running server; reactivation of the same UUID returns the existing signed license. A different UUID requires explicit lost-server replacement confirmation; ordinary activation never silently rebinds a licence.

## Prerequisites

Only server selection requires Node 24 and a container engine. Existing reachable Podman or Docker is reused; select explicitly with `--engine podman|docker`. An existing Node 24 is reused. Otherwise a private Node 24 runtime is downloaded from nodejs.org, checked against its HTTPS SHA-256 manifest, and extracted without changing the system Node installation.

Missing engines can be installed with WinGet on Windows, apt on Ubuntu (Docker or Podman), or dnf on Fedora (Podman). These operations can require the operating system's elevation prompt, sudo, engine startup, session refresh or reboot. The installer stops with the exact next step when the engine is unreachable; it does not choose, create, or switch an existing Podman machine or alter Docker socket permissions. Unsupported distributions require installing the engine manually. Ubuntu's Docker package names are `docker.io` and `docker-compose-v2`; other apt distributions may need manual setup. Missing Podman Compose can be installed as a private native binary from Docker's GitHub release, verified against the release's SHA-256 digest. `--compose-provider PATH` selects an existing Podman Compose binary. Docker Desktop supplies its own Compose. The bundle's doctor verifies engine access and Compose capabilities before server setup. `--no-install-prerequisites` disables automatic prerequisite installation.

For fresh network configuration use `--endpoint PRIVATE-IPV4` or `--tailscale`. Upgrades preserve the existing network and private identity. Tailscale must already be installed and signed in. The prerequisite check verifies the local Tailscale identity before setup starts. Existing installations accept rerunning the same network settings but reject a changed endpoint or switching to Tailscale during a normal upgrade. The installer uses the existing protected server operator for setup, license verification and startup. CA trust and owner bootstrap remain local verification steps.

Desktop uses the native Windows installer or installs an executable Linux AppImage at a stable launcher path. Experimental Intel Mac Desktop and meta-installer packages are available through the protected catalogue. Follow the [Mac setup guide](https://127vaults.com/setup-guide#macos) for installation and macOS approval. Extension packages are staged in a durable folder. Setup guides browser approval, asks for the extension ID, finds the installed Desktop/CLI connector (or asks for its executable), and registers the IDs. Windows setup runs registration through a separate Windows management process, outside the caller’s inherited registry view, and checks registry and manifest contents there. Interactive setup asks the user to confirm that the popup detects the unlocked client before marking the extension complete. CLI packages are extracted, with their path and native-host registration instructions. Updates retain CLI/extension folder paths and the approved native-host manifest; previous folders are retained for recovery. PWA uses the server's existing web assets, requires HTTPS and CA trust, and completes through the browser's Install app action. Client-only installs do not require Node or containers. Desktop account enrollment and vault credentials are handled by the clients.

For unattended extension setup, provide `--extension-ids ID` (comma-separated for Chrome and Edge) and optionally `--extension-host PATH`. `--yes` does not waive connector setup. Missing IDs, failed registration, or a declined connection confirmation leave the extension incomplete and its files in place for a later retry. Setup also runs for an already-current extension, including receipts from older installers that marked extraction alone complete. Unattended registration does not establish that a running browser is connected; verify its popup separately.

## First server sign-in

Run the installer interactively and paste your setup link when prompted. Select **Server** on the computer that will host your vault. The installer saves only the public CA certificate under Downloads/127Vaults (or 127Vaults in your home folder when Downloads is unavailable), then displays its exact path and SHA-256. It configures local administration before guiding first-owner creation. Verify and trust the CA on each device before opening the server.

Choose to set up local administration, then create a local operator username and password. Use these credentials at the installer’s `/admin/` address. On a fresh LAN or Tailscale installation, open `https://127.0.0.1:12781/admin/` on the server computer. Household members use the separate vault address and trust the same public CA. Choose first-owner setup to generate a local code that expires after 60 minutes. Import the verified public connection file in native Desktop, choose **Create first owner account**, enter the code, generate and save an account secret, and choose a master password. This creates the owner and enrolls Desktop over its pinned PQ connection. Windows/Linux CLI can instead use `127vaults create-owner USERNAME --email EMAIL`. New installations use conventional browser-compatible certificates. Native clients retain hybrid PQ key exchange. Existing or explicitly strict PQ certificate installations need ML-DSA-65 support; CA import cannot add that algorithm. To retry validation or request a new code without reinstalling, rerun `127vaults-install server setup` with the same installer state. A fresh setup link is not needed.

Choose home-network setup only when the container engine can publish the selected private address. A Windows Podman machine using its own NAT address may be unable to bind the Windows Wi-Fi address. Tailscale uses loopback publication and requires Tailscale on the server and each connecting device.

### Optional outgoing email for additional users

After the first owner is enrolled, choose whether to invite additional users. Choose No to finish without SMTP setup. If you choose Yes, the installer offers to configure outgoing email for their verification codes; you can still defer it. These are your mail provider’s sending credentials, not an owner or recipient email address. Have your provider's SMTP-over-TLS hostname for port 465, username, password or app password, and verified sender address ready. The installer stores the password in the server's private runtime directory and checks that the server starts with the settings. Delivery begins when an invited person requests a verification code. If you skip this step, rerun the installer on the host and select **Server** when you're ready.

## Existing servers and upgrades

Installer 0.1.8 discovers running 127Vaults installations publishing port 12780
through Podman/Docker before selecting fresh setup. It verifies the Compose project
against the initialized bundle and offers the existing server as a guarded upgrade.
An incomplete separate setup is retained in the installer receipt and on disk.
Multiple published installations or a conflicting completed receipt require explicit
selection/recovery; an occupied port never causes an automatic IP/port change.
`127vaults-install --discover` lists these candidates without an invitation or writes.
Stopped/unpublished servers can be adopted explicitly with `--from`.

Fresh setup checks port availability before initialization and gives each new
installation a separate private identity directory under the installer state root.
An already-bound invitation must match the selected installation before an upgrade
starts. Normal upgrades preserve identity, data, CA, licenses, admin credentials and
trial expiry. Installer 0.1.10 automatically manages the backup key and a new
backup directory; explicit backup path options remain available.

## Automatic backup onboarding (0.1.10)

Fresh server setup generates a random backup encryption key and shows its full
path, backup folder and saved settings. Defaults are under the current user's home:

```text
~/.127vaults/keys/<server-project>.key
~/.127vaults/backups/<server-project>/
~/.127vaults/installations/<server-project>/recovery.json
```

On Windows `~` is normally `C:\Users\<username>`. Keys are protected by owner-only
Unix permissions or a restricted Windows ACL. The recovery JSON stores locations,
not key contents or invitation credentials. Keep a separate safe copy of the key;
the same disk's copy alone is not off-machine recovery. Updates reuse the saved key
and choose a new backup folder automatically. The plan shows those paths before
confirmation. Lost saved keys are never silently regenerated.

Existing installations without saved backup settings are onboarded on the next
installer run; a newly generated key protects future backups, not older archives.
Older backups still require their original key. To retain a known manual key,
provide `--backup-key-file PATH` once; its location is saved. `--backup-dir` can
override the next backup destination. The standalone server setup has equivalent
onboarding in the next server bundle. For an already installed older server, the
source operator helper is `node deploy/recovery.mjs --directory <initialized-bundle>`.

Extension setup selects the newest installed native connector by its companion
CLI version, checks it meets the extension package version, displays the selection,
and replaces browser registration. On Windows it closes ports to the previously
registered binary when the path changes. A stale CLI receipt must not downgrade
a newer Desktop connector. Read-only site matching can be checked with
`node scripts/release/smoke-native-host.mjs <host> --site-origin https://vercel.com
--source desktop --expect-count 1 --receipt <new-private-receipt.json>`; no password
is retrieved.

The local 0.1.8 installer continues to obtain deployables from the current entitled
Cloudflare catalogue (currently 0.1.7); its version does not select matching component
versions. It does not alter published package manifests or downloaded server helpers.
`--hostname` is available for future DNS-capable server bundles and is refused for
the unchanged 0.1.7 server. See the server runbook for the prepared private-CA DNS mode.

Installer 0.1.9 also supports `--keep-existing-license` for an already licensed
server. Package downloads still require a valid entitled invitation, but its
activation binding is independent of the existing server's license. Setup verifies
the running server's active license against its local installation identity before
planning and verifies that identity, plan, expiry and seat limit again afterward.
It does not call trial activation, download/install a trial license, reset expiry,
or change either installation's binding. This option cannot initialize an unlicensed
server. Interactive setup offers it when the download invitation belongs to another
installation; unattended use must opt in explicitly. Directly issued development
licenses have no invitation link of their own.

For example, reuse the approved package-access invitation with
`127vaults-install --components server --keep-existing-license --plan` first.
Remove `--plan` for the guarded update. From 0.1.10 the saved recovery settings
supply the key and a new backup directory automatically. The packaged smoke script accepts
`--check-existing-license-plan` with `VAULTS_INSTALL_INVITATION` in the process
environment to verify this path without performing an update or activation.

For a server installed outside this app, adopt its initialized bundle on the first run:

```sh
./127vaults-install --components server --from /existing/server \
  --engine podman --backup-dir /protected/new-upgrade-backup \
  --backup-key-file /separate/existing-32-byte-key
```

Subsequent updates omit `--from` and reuse the saved recovery settings; backup path
flags are optional overrides. The existing upgrader stops writes, makes and rehearses
an encrypted backup, preserves identity/configuration/license, starts the new bundle,
and checks identity/schema/users/license. It supports schema 8 and 9. An initial
adoption compares against an unknown artifact digest and therefore performs a verified
upgrade even if the operator believes the payload is already current.

## Build and server policy

```powershell
cargo test --locked -p vaults-installer
cargo clippy --locked -p vaults-installer --all-targets -- -D warnings
.\release.ps1 installer -Platform both -Label installer-test
```

For the local Windows 0.1.8 installer against the unchanged live catalogue:

```powershell
.\release.ps1 installer -Platform windows -Version 0.1.8 -Label installer-discovery-dns-20261021
```

The release script checks the executable's embedded version and retains its
manifest and verification receipt under the normal versioned releases directory.
To extract the verified consumer archive for local testing and check read-only
server discovery, run `node scripts/release/smoke-installer.mjs --release <release-directory>
--extract-to <new-directory-outside-release> --output <new-private-receipt.json>`.
The extracted installer remains available for the human install/update test;
this command never performs that update or changes trial activation.

Combined releases use the coordinated version selected by `release-set.ps1` for every product, including the installer. The packaged installer executable and metadata must report that same version; `apps/installer/Cargo.toml` remains the development default. Add verified installer release directories to the trial catalogue input alongside the existing products. Builds stay internal until the complete combined release is accepted and published. Do not publish intermediate installers or client/server builds separately.

Use `release-set.ps1 build -Label NAME`, followed by `release-set.ps1 publish -Label NAME`.
If deployment succeeds but live download verification is interrupted, resume with
`release-set.ps1 verify -Label NAME`. This rechecks the tested packages and upgrade
evidence, confirms the saved Cloudflare target, verifies live authenticated downloads
and their checksum, and writes the publication receipts only after success. It
does not upload packages, provision resources or deploy the Worker again.

The authenticated `GET /api/trials/:id/installer` endpoint returns protocol 1, installation binding, entitled artifacts and `minimumInstallerVersion`. It does not expose R2 keys or bearer credentials. Installer requests include `X-127Vaults-Installer-Version` and use the existing bearer header. Configure `minimumInstallerVersion` in the Cloudflare deployment config (default `0.1.0`) to retire old installers. An authenticated installer below that floor receives HTTP 426 on plan, download and activation requests. Missing/invalid versions on the installer endpoint are also rejected. Browser flows remain available; this is a compatibility floor, not a replacement authentication boundary. Invalid operator policy fails closed.

The prompt design draws on [cliclack / Clack](https://docs.rs/cliclack/0.5.6/cliclack/) and argument parsing uses [clap](https://docs.rs/clap/4.6.1/clap/).

### Arch / Omarchy prerequisites

On Arch-based systems, including Omarchy, automatic engine setup uses
`sudo pacman -Syu --needed docker docker-compose` or the corresponding
`podman podman-compose` packages. An existing Docker engine with missing Compose
can install `docker-compose` alone through the same full-upgrade transaction.
Pacman retains its interactive transaction confirmation. Engine startup and
operator access remain explicit local steps.

Desktop installation checks `webkit2gtk-4.1`, `libsecret`, `fuse2` and `xdg-utils`
with `pacman -T` and installs missing prerequisites through the same transaction.
`--no-install-prerequisites` refuses missing dependencies with setup instructions.
An unlocked desktop Secret Service must be configured separately; the installer
does not replace the user's keyring provider. See [Omarchy client setup](client-install.md#omarchy--arch-linux-x64).

## Resume the setup handoff

After packages are installed, the combined installer saves `next-steps.json` beside `installation.json`. It records package installation separately from remaining setup. Run `127vaults-install --review-setup` (plus `--directory` for a custom installer location) to review what is working without another setup link. Ready means you explicitly confirmed that component is working; it is not a live server-health claim. The Desktop launch offer passes only the public connection file and still asks you to review the server before trusting it. Account invitations, passwords and purchaser setup credentials are not handed over.

Server maintenance lives in the extracted server bundle: `node install.mjs maintain` guides backups, isolated restore checks, certificate renewal, update preview and new-target recovery. Keep recovery keys separate and preserve the original installation identity.

## Optional browser trust

The installer now offers a separate, default-declined **Browser HTTPS trust** confirmation on Windows when configuring the server host or joining with a public connection file. This is source implementation pending the normal coordinated package release. It never follows automatically from the overall install confirmation, `--yes`, Desktop import or a client-download link.

The user reviews the server address and exact public PEM file SHA-256 through a trusted channel. Before changing trust, the installer checks the pinned HTTPS endpoint; the Windows helper rechecks the exact file bytes, CA signing constraints/key usage and certificate validity. It adds only that verified public CA to **Current User / Trusted Root Certification Authorities**, never Local Machine. The consent text explains that CA trust extends beyond a single URL. Windows confirmation or managed policy can still prevent the change; failure keeps the installation and identity intact and points to the manual guide. There is no policy override or certificate-warning bypass.

Restart the browser and confirm the exact address has no certificate warning. An online login and offline app readiness are separate: service-worker installation and complete cached files are needed for the latter, followed by unlock/sync for the encrypted vault copy. Desktop/CLI app-specific pinning does not configure browser trust. Firefox may follow OS roots or managed policy; Linux browser/distribution differences use guided manual import. See the public setup guide's `#browser-trust` section for platform steps and removal guidance.

Tests use the helper's check-only path and never add a root to the developer's real trust store. Clean-host browser acceptance and an explicitly approved real import remain release checks.


Fresh Manage links are validated before choosing local state. When old installer state
exists, normal setup offers a separate setup directory selected automatically from
a labelled hash of the grant identity. Each fresh server receives separate identity
and Compose volumes. The default state records the active setup so ordinary server
commands resume it. A running old server is never adopted for an unbound fresh link;
the error identifies its Compose project and an explicit stop command. Nothing is
stopped, upgraded or deleted automatically. Bound-link update handling is retained.

Server Compose includes outbound networking for Manage HTTPS validation and configured
SMTP. The database stays on the internal backend; server listeners remain bound to
the backend address and only relay ports are published. Failed initial validation
reports a fixed diagnostic code and retries after one minute. Successful validation
keeps the seven-day check / thirty-day signed offline allowance. Rerunning owner
bootstrap explicitly retries overdue validation without rotating credentials.
