# Official CLI MVP

The CLI is a first-party client using the same OPAQUE, encrypted-vault, device-key,
and signed-sync contracts as web. The server receives neither the master password
nor plaintext item fields. `login` starts a per-user local unlock agent that keeps
the online session, usable encryption keys, device signing authority and temporarily decrypted data in memory. The agent’s owned account-secret and master-password input buffers are zeroized before its command loop starts, including on authentication failure. Decoded secret and signing-seed temporaries use zeroizing buffers. The agent locks after 30 minutes without an authenticated non-status command, or on `lock`/`logout`. Status polling does not extend the lease. Key cleanup precedes best-effort network logout. This is application-level cleanup, not a guarantee that an OS, runtime, pipe or process dump retains no transient copies.
Item passwords and unlock credentials use no-echo prompts; item `get` redacts the
password.

## Human web ↔ CLI run

Keep `https://127.0.0.1:12780` open and unlock the existing owner in the web app.
Use a disposable local CLI profile:

```powershell
cargo run -p vaults-cli -- server trust --url https://127.0.0.1:12780 --ca .tools\acceptance-ca.crt --server-id 127vaults-local --config-dir .127vaults-cli
cargo run -p vaults-cli -- login <owner-username> --enroll --config-dir .127vaults-cli
```

During enrollment:

1. The CLI submits a signed request and displays an eight-character code.
2. In the already-enrolled web app, open **Trusted devices**, enter that code,
   and select **Approve CLI device**.
3. The CLI polls for the bound browser approval, verifies its signature, proves
   possession of its proposed key, and sends that proof to the server.
4. The CLI stores its device key only after it receives and validates the
   server's success receipt. No enrollment JSON is copied between clients.

An already enrolled CLI can also approve the new client; see trusted-device
management below. The requesting CLI prints its code, full device UUID and
SHA-256 signing-key fingerprint to stderr while it waits. The existing desktop
enrollment callback remains compatible with its code-based UI.

`login --enroll` continues into login after enrollment. For later login checks use:

```powershell
cargo run -p vaults-cli -- login <owner-username> --config-dir .127vaults-cli
cargo run -p vaults-cli -- status --json
cargo run -p vaults-cli -- vault list
cargo run -p vaults-cli -- vault info Private
cargo run -p vaults-cli -- item list
cargo run -p vaults-cli -- item get I-0123456789
cargo run -p vaults-cli -- item create --field title=Example --field website=example.com --field username=owner
cargo run -p vaults-cli -- item edit I-0123456789 --json '{"title":"Example","website":"https://example.com","username":"owner","password":"replacement"}'
cargo run -p vaults-cli -- item list --all
cargo run -p vaults-cli -- vault default V-0123456789
cargo run -p vaults-cli -- sync
cargo run -p vaults-cli -- conflict list
```

## Trusted-device management

`item edit` currently replaces the item's content; it does not apply a partial
field patch. Supply the title and every standard/custom field you want to retain.
For secrets, use `--json -` with standard input or `--json @<private-file>` rather
than putting passwords in command arguments. A username-only input is refused
because the replacement requires a title. Interactive editing also collects a
replacement rather than prefilled existing values.

If connectivity disappears after an edit is encrypted and queued, the client
reports `queued: true, offline: true`; it preserves the exact signed operation
for a later `sync`. A successful reconnect clears the offline indication.
Certificate, authorization and conflict failures remain explicit errors.

These commands use the selected CLI profile's unlocked, online agent. Log in
first; an offline unlock cannot read server device state, approve an enrollment,
or revoke trust. They use the same pinned HTTPS, session cookie, Origin and CSRF
boundary as the other authenticated commands.

```powershell
127vaults device list
127vaults device inspect ABCDEFGH
127vaults device approve ABCDEFGH --device-id <full-new-device-UUID> --fingerprint <full-SHA256-fingerprint>
127vaults device revoke <full-other-device-UUID>
```

Add `--config-dir PATH` to select an explicit profile. List returns the account's
device metadata and `currentDeviceId`; inspect returns the proposed device UUID,
enrollment UUID, signing-key fingerprint and expiry without approving anything.
Inspection does not print the raw public key, account ID, poll token, signing
key or session credentials.

To enroll a second CLI without a browser:

1. Log in with the already enrolled Client A.
2. Configure trusted endpoint/CA material in a **new** Client B profile, then run
   `127vaults device enroll --username USERNAME --config-dir CLIENT_B` there.
3. On Client A, inspect the displayed code. Compare the proposed UUID and complete
   fingerprint directly against Client B's output.
4. Approve on Client A with that code, `--device-id` and `--fingerprint`. Type
   `yes` at the confirmation prompt. Client A re-inspects the request and binds
   its signature to the reviewed enrollment, device and signing key.
5. Client B verifies the approval, proves possession, receives a success receipt
   and stores its device identity. Log in on Client B to start its own agent.

Approval's JSON result includes `enrollmentComplete: false`: approval is one step;
the requesting client still has to finish possession proof and enrollment. A
changed enrollment, device or key is refused before signing. Invalid polling
responses fail rather than looping, and polling has a monotonic ten-minute
deadline in addition to server expiry and the HTTP request timeout.

Approve and revoke require interactive confirmation. For deliberate automation,
append `--yes`; approval still requires the expected device UUID and full
fingerprint and still performs the review checks. Prompts/review are written to
stderr so successful list/inspect/approve/revoke stdout remains JSON. Redirected
input without `--yes` is refused before any approval or revocation request.
Cancellation leaves trust unchanged.

Revocation only accepts an active device listed for the account and refuses the
current device, including alternative UUID capitalization. Successful revocation
invalidates that other device's server sessions and records an audit event. It
does not erase an offline encrypted replica or guarantee immediate offline lock.
Credential rotation and lost-device recovery remain separate release work; no
CLI rotation command is exposed. The browser native host and read-only connector
agent cannot dispatch these device-management commands.

### Repeat the device-management checks

```powershell
pnpm test:device-management
pnpm test:device-management --rust
```

The first command needs a working Podman engine and the locally available
`docker.io/library/postgres:17-bookworm` image. It creates a new loopback-only,
in-memory PostgreSQL fixture, installs the current schema, verifies enrollment,
approval, replay, account isolation, sessions and revocation audit, then removes
the container. It never reads `.env`, uses a live database, or pulls an image.

`--rust` also needs Cargo and the local `docker.io/alpine/openssl:3.5.4` image.
It compiles the CLI library test binary and creates an ephemeral CA and server
certificate, then runs the Rust client against the production device handlers
and the real PostgreSQL store over pinned-CA HTTPS. This fixture supplies a
preauthenticated account context; it does not verify OPAQUE login, OS keyring
storage, a full two-agent terminal walkthrough or clean-machine installation.
The fixture's certificates and keys are removed afterward. `--docker` selects
Docker as an unverified alternate engine until its host matrix is run.

## Vault and item workflow

### Browse from a terminal

JSON remains the default for scripts and redirected output. Select `--format table`
for readable vault and item lists:

```powershell
127vaults vault list --format table
127vaults item list --vault Personal --format table
127vaults item list --all --search mail --format table
127vaults item list --all --favorites --type login --format table
127vaults item list --vault Personal --search router --type wifi --format json
```

`--search` matches title or website without case sensitivity; `--favorites` and
`--type` combine with it. Filtering works with both formats and uses the verified
local encrypted indexes, including offline and queued edits. It does not open item
bodies or search usernames, passwords, notes or custom fields. Legacy items with no
type marker count as logins. `--type passkey` finds dedicated passkey items; a login
that also holds a passkey retains its login type. All-vault lists omit archived
vaults, as before.

### Prepare for offline use

Run `127vaults status --offline-review` while the profile is unlocked. Use
`--json` for structured output. This reads the local replica summary through the
agent. It does not request a server sync, open item bodies or extend the unlock
lease. Ordinary `status` output is unchanged.

The report includes the active vault count and the oldest verified sync across
local copies, including any retired copies still present on disk. Missing and
future timestamps have no age estimate. The pending count includes settings.
Unknown status is a reason to reconnect and investigate, never evidence that
all changes have been uploaded. Run `127vaults sync` before disconnecting,
then check the report again.

Make sure your unlock credentials are available. Keep your original device
intact while you test an offline unlock on the device you plan to use. Open a
recent item in each vault you need. A local unlock file can exist even if it
is unusable, and an empty sync queue cannot establish that another device has
uploaded all of its changes.

### Review a large vault

Start with a count to avoid listing account names in shared terminal output.
The count covers all matches in your chosen vault scope. It prints one number
even in table mode. It cannot be combined with sorting or pagination.

```powershell
127vaults item list --all --summary --format table
127vaults item list --all --favorites --codes-only --format table
127vaults item list --all --missing-website --count
127vaults item list --all --missing-website --sort title --format table
127vaults item list --all --repeated-titles --sort title --format table
127vaults item list --vault Personal --host accounts.example --format table
127vaults item list --all --search "mail company" --all-words --format table
127vaults item list --all --search mail --title-only --limit 10
127vaults item list --all --sort website --limit 10 --offset 10 --format table
```

- Use `--codes-only` to get selection codes without plaintext names or websites.
  In JSON, each match contains `code` and, with `--all`, `vaultCode`. Table mode
  prints the vault code first and keeps both codes complete on a narrow terminal.
  Codes are stable references. Avoid pasting them into public messages.
- Use `--summary` for counts by item type, website coverage and repeated titles.
  The output omits titles, site names, vault IDs and item codes. Shared hosts are
  distinct website hosts with more than one login in the selection. A recognized
  host does not guarantee autofill. A repeated-title group counts once regardless
  of how many entries have that title. The separate item count includes all
  entries in those groups. Aggregates can still reveal how many records you have.
- Use `--missing-website` for logins with blank websites. A missing website
  prevents a site match in the extension. Verify the service address independently
  before updating it.
- Use `--repeated-titles` to find nonempty titles occurring more than once after
  other filters. Comparison ignores case and surrounding spaces. Equal titles
  can refer to different accounts. Review each entry before making changes.
- Give `--host` a hostname like `accounts.example`. A match ignores the saved port
  and path. A subdomain or an address mentioned in a path does not match.
  This inventory filter does not control extension fill eligibility.
- By default the search phrase stays together. `--all-words` allows words in
  any order across title and website. Add `--title-only` to exclude website text.
  Avoid private values in search arguments because shell history can retain them.
- Sorting by website groups recognized hosts and puts missing hosts last.
  Offset skips matches after sorting, then limit caps the remaining output.
  Each invocation reads the current index. Changes between calls may move rows
  across page boundaries.

Tables show complete selection codes. All-vault item tables also show each vault's
V-code, so you can use `item get I-CODE --vault V-CODE` to disambiguate the source.
Vault tables mark each vault Active or Archived. Long titles and sites use an
ellipsis; use `item get` to read the complete item. A narrow table switches to
labeled records and keeps the selection codes complete. For a known terminal width,
use `--format table --width 40` (24–240 columns). Otherwise, tables use a valid
`COLUMNS` environment variable on terminals, then the detected terminal width
(bounded to 24–240), then 100 columns. Redirected tables also
default to 100 columns unless `--width` is supplied. Tables suppress control and
bidirectional formatting characters in names and sites and never print
password-class fields. JSON retains the existing schema and escaping.

Run `pnpm check:cli` for the repeatable Windows/Linux development gate, or
`node scripts/check-cli.mjs --receipt target/cli-check.json` to retain a verification
receipt. The gate runs formatting, linting, CLI tests, a local executable build and
command-line argument checks; it does not publish packages.

### Select a vault

A successful login remembers its profile path, so later commands can omit
`--config-dir`. Supplying a non-default path still selects that profile explicitly.
If the account has exactly one vault, item commands can omit `--vault`; accounts
with zero or multiple vaults receive an explicit selection error.
`item list --all` returns item summaries from every local vault with their
vault IDs; create, edit, and get still require an unambiguous destination.
`vault default` shows the preferred vault for this local profile; pass a vault
selector to set it, or `--clear` to remove the preference. The desktop opens
that vault on unlock when it uses the same profile directory. This preference
stores only the vault UUID locally and works offline.

`vault archive VAULT` retires a vault while keeping its encrypted items
recoverable; `vault restore VAULT` makes an archived vault writable again.
Archive requires an online, synchronized vault with no pending edits or conflicts
and a settled signed checkpoint. The CLI saves an encrypted-settings removal
request before sending it, so repeating the same archive command resumes a
request whose response was lost. `vault list` marks retired vaults; unqualified
item commands and `item list --all` use active vaults.

`vault move SOURCE --to DESTINATION` copies each decrypted item into fresh
destination ciphertext and retires the source only after every copy, signed
create operation, checkpoint, and plaintext comparison succeeds. The move
reserves destination item IDs in a local journal before copying; repeating the
command resumes the same IDs after interruption. The server keeps the retired
source recoverable. `vault removal-status` shows the pending plan and item IDs.
If a source changes during copying, the CLI stops with both vaults intact;
`vault abort-move --keep-copies` clears an unfinished plan after the operator
reviews destination copies. A final removal request must be retried instead of
aborted. The saved removal preference records the preferred choice; archive and
move commands still require an explicit source and move requires a destination.

`sync` submits queued operations, refreshes verified replicas, and reports how
many operations remain pending. Conflicts keep their signed local request until
an explicit choice. `conflict list` shows operation IDs and field names;
`conflict show <operation-id>` shows the local draft with password fields redacted.
`conflict compare <operation-id>` refreshes verified server state without submitting
the queue and returns both versions with built-in, custom and related password
fields redacted. It includes the owning vault/item/operation IDs and reports an
absent server item explicitly. Failed/offline comparison preserves the queued edit.
Use `conflict resolve <operation-id> --keep server` to discard only that queued
operation, or `--keep local` to encrypt and queue the local draft against the
current verified item. Add `--vault` when multiple vaults are available. A
remote deletion cannot be overwritten by `--keep local` through this command.

`conflict merge <operation-id> --base local --field-source title=server` saves
the local version's fields with the verified server title. The base is required;
repeat `--field-source FIELD=local|server` for `title`, `website`, `username`,
`password`, or `customFields`. Custom fields are selected as one complete array,
including type metadata and related sections. Unknown or repeated field choices
are refused. The command retrieves secret values internally, without requiring
passwords in command arguments or printing them. An absent server item is refused
and its queued edit is retained.

Create and edit are noninteractive by default. They accept an inline JSON object,
JSON from stdin (`--json -`), JSON from a file (`--json @path`), or repeatable
`--field KEY=VALUE` arguments. Use `--interactive` to request terminal prompts.
Plain website domains are normalized to HTTPS; HTTP(S) URLs remain accepted.
Unknown KVP names create custom text fields; use `NAME:TYPE=VALUE` for a typed
custom field, for example `--field pin:password=1234`. JSON uses the web-compatible
`customFields` array with `label`, `type`, and string `value` members. In PowerShell,
prefer `--json @item.json` or pipe a here-string to `--json -` to avoid shell quoting
of an inline JSON object.

First-party CLI types are `login`, `bank`, `card`, `wifi`, `router`, `ssh`, `password`, `note`, `identity`, `passport`, `license`, `membership`, `database`, `email`, `medical`, `api`, and `custom`. Select one with `--type` or a JSON `type` property. For example,
`item create --type wifi --field title=Home --field ssid=Home --field password=...`
stores the same encrypted type marker used by desktop and web. Known field IDs
such as `card_number`, `cvv`, `ssid`, `host`, and `port` retain their first-party
identity when supplied with `--field`. Use `:password` for sensitive typed
fields, such as `card_number:password=...`. Custom field types include text, concealed passwords, URLs, dates, email, numbers, notes, phone numbers and addresses. Authenticator setup is stored in the concealed `__127vaults_totp` field.

JSON `customFields` also accepts the
desktop section marker and section field IDs, so a desktop item can be edited
without changing its section structure. `item get` reports `itemType` and keeps
password-class values redacted; `--password FIELD` remains the explicit reveal
path. `item list` shows every type by its encrypted title/website index without
opening item bodies, so it does not display type or section labels.

Vault selectors accept the displayed name (`Private`), generated `V-…` code, or
internal UUID. Item selectors accept a unique title, generated `I-…` code, or
internal UUID. Generated codes are stable, non-name-derived references; an
unlikely collision fails as ambiguous rather than selecting the wrong record.

Normal `item get` output redacts password fields. To emit only the current MVP
password field for piping, opt in explicitly (the trailing newline is preserved):

```powershell
cargo run -q -p vaults-cli -- item get I-0123456789 --password password
```

Command output and downstream processes can expose or retain the password; shell
history, command arguments, and logs never contain the value unless the caller
explicitly redirects or passes the output onward.

Reload the web vault after the CLI create/edit and verify the encrypted change is
present. A different existing trust or device profile is never overwritten.

## MVP limits

- Windows stores the device seed in Windows Credential Manager; Linux uses the
  platform secret service. The unlock agent's random loopback capability is kept
  there as well; only its non-secret port is written to the profile. No plaintext
  item cache, master password, account secret, session token, or root key is
  written to the profile.
- Endpoint trust accepts loopback, RFC1918 LAN, or explicitly asserted Tailscale
  identities only. The CLI trusts only the supplied installation CA.
- QR enrollment and opt-in selected-admin/lost-credential recovery remain separate work. Encrypted offline replicas, signed checkpoints, explicit conflicts, device approval/revocation and credential maintenance are implemented. Physical terminal and clean-machine Windows/Linux acceptance remain tracked separately.

## Remember an account secret safely

By default a fresh login asks for both credentials unless this CLI profile already has an unexpired remembered secret. To opt in:

```text
127vaults login USERNAME --remember-secret --config-dir PROFILE
127vaults account-secret status --config-dir PROFILE
127vaults login USERNAME --no-remembered-secret --config-dir PROFILE
127vaults account-secret forget --config-dir PROFILE
127vaults lock --config-dir PROFILE
```

The master password remains required at every fresh login. Remembering happens only after successful authentication. The secret and thirty-day expiry are stored together in OS credential storage, bound to the canonical local profile, trusted endpoint, installation, device and username. There is no plaintext-file fallback. An expired or malformed entry is ignored and deletion is attempted. Expiry uses the local clock; it is not hardware-enforced. Forgetting does not erase vault data or end an existing unlock lease; use lock as well. The CLI cache is separate from Desktop’s cache.

## Rotate credentials and recover an interrupted change

Desktop also exposes these operations under **Settings → Profile → Change
Vault credentials**. If the server reply is interrupted, use **Resolve pending
credential change** on Desktop’s unlock screen. Web and the installed web app
provide the corresponding flow in their browser profile.

Sync all devices first. Credential rotation uses a fresh online login and the existing device-signature/OPAQUE ceremony, rewraps the same encryption root, and preserves existing vault keys. It refuses local pending edits or conflicts. Secrets are hidden prompts, never command-line flags.

```text
127vaults credential rotate-password --config-dir PROFILE
127vaults generate account-secret
127vaults credential rotate-account-secret --config-dir PROFILE
127vaults credential status --config-dir PROFILE
127vaults credential resume --config-dir PROFILE
127vaults credential abort --config-dir PROFILE
```

The generate command explicitly prints a cryptographically random 32-byte account secret as 64 hex characters. Save it in your recovery materials before rotating; explicit generation/output can remain in terminal scrollback or downstream tools. Password rotation requires fresh sign-in on other devices. Account-secret rotation also replaces this device identity and requires other devices to enroll again. It cannot remotely erase other devices’ encrypted replicas or prevent offline decryption when those devices retain the required credentials.

A durable rotation journal contains only public metadata, encrypted root/settings envelopes and the proposed identity. It contains neither credentials nor private keys. The replacement signing key goes into the OS store before commit. A lost/ambiguous reply leaves the previous local profile intact. Resume authenticates the new credentials online before applying the new local state. Abort must authenticate the old credentials online before discarding the intent. Do not delete the journal or rerun rotation blindly after a timeout. Local promotion is resumable after interruption. Remembered CLI secrets are cleared during local promotion where OS deletion is available.

## Replace a lost CLI device

Prepare a fresh profile with the correct server connection, preserving the old profile and queued data. Then run:

```text
127vaults credential recover-device USERNAME --config-dir NEW-PROFILE
```

An existing trusted device must approve enrollment. Supply the account secret and master password through the hidden prompts, then review and revoke the lost device. This recovers a client connection, not lost encryption credentials. If every trusted device or the required encryption credentials are gone, this command does not bypass enrollment or decrypt data. Selected-admin recovery is not implemented.

## What is stored where

| Storage | Contents |
| --- | --- |
| Plaintext profile metadata | Username, server URL, installation/device IDs, public CA, public tenant binding, agent port and non-secret preferences |
| Encrypted local files | Vault contents, encrypted queued changes, wrapped-root offline unlock record, protected license/settings envelopes; associated signatures, identifiers and sync metadata may be public |
| OS credential store | Device signing seed, random agent authorization capability, and optional CLI remembered account secret with expiry |
| Unlocked memory | Usable vault/root/device keys, online session authority and temporarily decrypted fields |
| Explicit user-directed output | Generated secrets, requested password fields and explicitly requested plaintext exports |

Normal profile/replica writes do not store the account secret, master password or unwrapped keys in plaintext. OS-backed device storage is software protection under the signed-in user, not a demonstrated non-exportable TPM identity. Malware with that user’s authority, process inspection and deliberate plaintext output remain outside that protection.
