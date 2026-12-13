# Local independent releases

The [independent authentication review](../security/peer-trust-and-authentication-review.md)
is tracked separately from the publication workflows. Publication does not attest
that the review took place; local tests and CodeQL do not substitute for it.

## Explicit issuer replacement for fresh installations

Routine builds preserve the active catalogue's issuer pins. To replace a
disposable issuer, provision a fresh protected directory with
`node scripts/ops/prepare-private-trial.mjs init <new-external-directory>`.
Retain the old directory for rollback and copy the other deployment credentials
into the new protected directory without overwriting its `issuer.pem`,
`issuer-keys.json` or `issuer-policy.json`. No database deletion is required.

Set the private deployment configuration's `secretsDirectory` to that directory,
`issuerAlgorithm` to `ML-DSA-65` and `allowClassicalIssuer` to `false`.
Set `issuerPublicKeys` in the private release-set configuration to its
`issuer-keys.json`. The coordinated builder validates this explicit replacement,
checks the private/public pair and embeds the new pins in the server package.
Replacement pins are included in the build request identity; changed pins cannot
resume an old request or reuse a server output with different pins.

When the baseline package pins the previous issuer, set `acceptanceIssuerPrivateKey`
to its retained private key. Set `acceptanceAllowClassicalIssuer: true` only if
that old fixture issuer is classical. These settings affect only the isolated
upgrade/restore test driver, never the released licence service. The publication
workflow resolves these paths before copying the private release configuration.
The new catalogue and licence service must use the same new public key.
Existing licences signed by a replaced issuer are not new-issuer licences;
issue fresh licences for fresh installations. This procedure does not claim an
existing licence migration or require deleting Manage records. A Manage
entitlement bound to a retired issuer cannot use **Replace server** to move to
the new issuer. Reopening its invitation cannot change its issuer. For a clean
test, use a separately approved, unbound entitlement on the current catalogue;
keep the old entitlement record and do not enable classical verification in
the active release as a workaround. For an eligible activated preview, use the
separate Admin rollover below if the old signing key is available.

### One-time preview licence rollover in Admin

Leave this off for routine deployments. To arm it for the 0.1.28 cutover, add
`previewLicenseIssuer: { "keyId": "<old issuer id>", "publicKey": "<old Ed25519 public PEM>" }`
to the private separated-site deployment config. Take the public key from the
verified preview release, not from a user-supplied licence. Deploying this config
passes the pin only to Admin. The old private key stays offline; it is never
added to a Worker or uploaded.

1. Stop the old server. In Admin, open the eligible request's **Move preview
   license to 0.1.28** action. Review the old installation and licence IDs,
   expiry, and user limit. Cancel the prompt while preparing the revocation.
2. Create the signed revocation offline using the archived preview issuer:

   ```powershell
   node scripts/ops/issue-license-revocation.mjs --private-key <old-private-key-file> --key-id <old-key-id> --installation-id <installation-id> --license-id <license-id> --revoked-at now --allow-classical-issuer true --output <new-revocation-json>
   ```

3. Reopen the action, paste the signed revocation JSON, and confirm that the
   old server is stopped. Admin verifies both old signatures, retires only that
   binding, records the old licence and revocation in history, and invalidates
   its existing grants and link. It sends no email. The new link is available
   from **Preview existing invitation** or in Manage under **Ready for fresh
   installation**.
4. Use the new link with an empty 0.1.28 server. The current issuer signs the
   replacement with the original expiry and seat limit. The old ID cannot
   reactivate. Apply the signed revocation to the old server if it is ever
   brought back for read-only/export; Manage does not remotely stop it.

Remove the optional Admin pin after the eligible previews are staged. New
activations still use the current ML-DSA pin. Coupon or zero-cost checkout alone
does not activate a server: unbound entitlements already activate normally.

## Required process for every package publication

A request to publish packages authorizes this complete workflow, including the
push to the configured GitHub remote on `main`. Individual build commands remain
useful for internal candidates; a published release is complete only after all
steps below succeed.

Use the existing `release-set.ps1 build` and `release-set.ps1 publish` scripts
for installer/package builds and Cloudflare upload/deployment. Routine releases
do not call for R&D, a new build pipeline, or manual deployment workarounds.
Investigate or change those scripts only to resolve an observed failure or a
missing required capability, and verify the fix before resuming.

1. Select the next coordinated version. Prepare versioned release notes in
   `docs/release/X.Y.Z.md` and on the public Downloads page, retaining earlier
   site notes. Commit the intended release source on `main` before building.
2. Treat v0.1.28 as the first supported server. Require a fresh licensed installation, owner and encrypted-item checks, and a backup/restore with owner verification; pre-baseline previews are not an upgrade input or a supported migration. From v0.1.29 onward require an actual upgrade from the deployed supported baseline as well. This distinction does not waive exact-source CodeQL review.
   Run `release-set.ps1 build` for the full package set and Windows/Linux
   standalone installers. Keep the built-in checks, embedded agreement checks,
   and isolated upgrade/backup/restore gates. Include installers in every release
   even if their functionality is unchanged; stamp and verify the coordinated
   version and exact source commit rather than relabeling an older binary.
3. Run `release-set.ps1 publish` once for the complete tested set. This deploys
   the Cloudflare site/Worker, public release notes and private R2 catalogue, and
   verifies remote hashes and protected delivery. Preserve existing credentials,
   invitations, installations and rollback evidence.
4. After deployment, run `pnpm check` and `pnpm test` as additional local
   verification. Confirm that the versioned site notes are live. Resolve failures
   before declaring completion; preserve receipts from unsuccessful attempts too.
5. Commit the completed related changes on local `main` and push `main` to the
   configured GitHub origin. Include all intended release source commits; never
   force-push or sweep unrelated uncommitted work into a release. Immediately
   before creating the GitHub tag/release, fetch remote `main`, confirm local
   `main` and remote `main` have identical commit IDs and zero unpushed commits,
   and confirm the exact package source commit is reachable from remote `main`.
   After publication, synchronized `main` may contain later commits. Tag the
   verified package source and confirm its versioned notes match the GitHub
   release notes file on the current checkout. Build and site-only publication
   entry points still require the exact dispatched checkout.
   Confirm no intended release changes remain uncommitted. Stop tag/release
   creation until this verification passes; no additional user approval is needed.
6. Use `scripts/release/github.mjs` with the release output root to create or
   verify the GitHub `vX.Y.Z` release and tag at the exact package build commit,
   publish its notes, and attach both standalone installer archives plus their
   combined SHA-256 checksum file. Assets are required for every release even
   when installer code has not changed. Verify the remote asset hashes and sizes.
7. Push any final related commits on `main`, confirm the working tree and remote
   state, and retain build, deployment, local-check and GitHub asset receipts.
   Report the version and links to both sets of notes.

The GitHub tag identifies the package source commit; subsequent release tooling
or documentation fixes may place `main` ahead of that tag. This process does not
change repository visibility or publish installer downloads on the public site.
GitHub assets inherit the repository's visibility. Those public-distribution
decisions remain separate from the release workflow.

## Self-hosted GitHub publication

The manually dispatched `Publish coordinated release` workflow runs the same
complete process on the provisioned Windows workstation (including Linux builds
through WSL). Prepare, commit and push the versioned Markdown/public notes first;
select main and provide that coordinated version. The runner checks out the
dispatched commit separately; the developer checkout can keep moving. The job
publishes Cloudflare and GitHub through the existing scripts, retains private
receipts, and verifies that the exact package source remains on pushed main. See
[self-hosted runner and workflow setup](self-hosted-runner.md).

Build and verify Intel Desktop and installer on the local Intel Mac at the
exact source commit. Before dispatch, copy the output over a private channel
into `C:\Projects\127Vaults-Releases\intel-mac-packages\SOURCE_COMMIT`
on the Windows workstation. Keep the staging directory writable only by
trusted release operators. The workstation verifies these packages before
building Windows and Linux. Only after those stages pass does the hosted
`macos-15` runner build Apple Silicon Desktop and installer. That job runs
package architecture, signature, version and checksum checks, with full ARM
tests available in the separate Mac check workflow. The hosted release job
runs the standalone installer only with `--version`. Desktop, its sidecars
and the vault server stay stopped. Windows imports the
encrypted ARM handoff and seals the twelve-package set for acceptance.
The Windows packaging, acceptance and deployment jobs run `scripts/build-fixture.mjs --provision`
to prepare the Rust WASM target and check or install the pinned checkout-local
`wasm-bindgen` generator. Site publication uses the same preflight.
The Intel and Apple Silicon archives and each architecture’s checksum list are also attached to GitHub.
These builds use production profiles. Desktop is ad-hoc signed and requires
manual macOS approval, with installation guidance in the versioned notes.
Manage and Admin list the Mac packages from the same protected catalogue.
The coordinated package set uses the normal build and acceptance gates. Publication also requires
successful CodeQL analyses for all four configured languages at the exact
source commit and no unresolved open findings. The workflow retains that
review receipt before deploying. The publish job installs locked dependencies
before rechecking the enrolled Admin runner. Workspace checks and tests run
before packaging; after deployment, verify live delivery and release notes,
then publish and verify the GitHub assets. Do not repeat workspace tests in
the production job.

## Complete installer set and Cloudflare publication

For a direct local coordinated build, prepare the Desktop and installer pairs
for both Mac architectures from the same commit and version using
`scripts/release/experimental-mac.mjs`. Set `macPackages` in the private
release-set configuration to the transferred root containing the
`macos-arm64` and `macos-x64` directories under both `desktop/VERSION`
and `installer/VERSION`. For separate roots, set `intelMacPackages` to the
Intel root and `macPackages` to the ARM root. Then run on Windows:

```powershell
.\release-set.ps1 build
.\release-set.ps1 publish
```

`build` pins committed HEAD and selects one coordinated version above every
component in the active private catalogue (including the installer), and prepares server/web/admin, Windows/Linux desktop,
Windows/Linux CLI and the Chromium extension, and imports the verified Mac Desktop and installer packages for both architectures. It runs the existing product gates,
website/Cloudflare tests, checks the adopted agreements inside every package, and
rehearses an isolated server upgrade from the active package plus backup/restore
and signed-license preservation. Existing installations are left running. A set
becomes publishable only after all required checks pass.

`publish` selects the last successfully tested set, rechecks its hashes and
acceptance evidence, backs up D1, compiles a Cloudflare dry-run, checks the existing
resources and bucket privacy, applies pending D1 migrations, uploads every
artifact to private R2 and verifies the remote SHA-256 values. It activates one
complete catalogue, verifies protected download access and hashes the full server
download through the live website. Only then does it update the local default
deployment configuration. Existing releases and rollback inputs are preserved.
This also publishes the committed public website and Worker; changing those
sources after the build requires building a new tested set.

Both commands support `-Plan` for a preview without builds or remote changes.
If the workstation is signed in with the installed `cf` CLI, run `cf auth whoami`
to refresh/check its session and add `-UseCloudflareCliAuth` to the release command.
This explicitly reads the CLI's default profile (respecting `XDG_CONFIG_HOME`) and
passes only its access token to the deployment child process. Existing
`CLOUDFLARE_API_TOKEN` takes precedence. Credentials are never printed or copied
into release files; this option does not change account permissions or targets.
Use `-Label lowercase-name` on `build` to choose a stable name; retry the same
label and `-Ref` after a failure to reuse completed, verified outputs. A changed
revision, version or baseline requires a new label. `publish -Label name` selects
a specific tested set. Use `-Help` for the short command reference.

Defaults reuse `.cloudflare-deploy/config.json`, the existing issuer and R2
credentials, `C:\Projects\127Vaults-Releases` (relative to this repository's
parent), the user's release cache, Ubuntu-24.04 WSL, native Docker Compose
connected to the selected Podman machine, and 7-Zip. Windows/Linux build tools,
Node 24, the pinned pnpm/Rust/WASM tools, WSL Python/dpkg-deb and an authenticated
Cloudflare CLI must already be installed. Native Compose must support
`compose ls --format json`; the legacy Python provider is insufficient.

Optional overrides live in the ignored `.cloudflare-deploy/release-set.json`:

```json
{
  "deploymentConfig": "config.json",
  "wslDistro": "Ubuntu-24.04",
  "port": 12935,
  "version": "0.1.4"
}
```

Omit `version` to increment the highest current component version and use that
number for the entire set. An explicit version must exceed every component;
reusing a published version or mixing component overrides is rejected. Legacy
`versions` settings are accepted only when they resolve to one common newer
version. This numbering does not replace protocol/compatibility checks. Other optional fields are
`outputRoot`, `cacheRoot`, `wslUser`, `linuxCacheRoot`, `composeProvider`,
`sevenZip` and `r2CredentialsFile`; Windows paths in JSON need escaped backslashes
or forward slashes. Relative paths resolve against that private settings file.
Upload credentials default to `secrets/r2-upload.json` under the active deployment
secret directory, or `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` in the environment.
Keys are preserved and never included in packages. The workflow targets the
existing Cloudflare deployment; first-time provisioning remains a separate step.

Older-major catalogue routes are preserved for existing approved downloads.
Build requests, catalogue, test evidence, delivery verification and rollback
configuration live in `<cacheRoot>/sets/<label>`, with a private pointer beside
the settings file. No per-release Markdown receipt is added to the repository.
These commands do not push Git refs.

## Individual products

`release.ps1` prepares one product at a time. It does not publish, push, create
GitHub releases or install a runner. The Node engine underneath it can be called
by future CI without duplicating the build logic. Web assets continue to ship
inside the server image; `web` reports that restriction instead of pretending to
produce an independently deployable web release.

## Commands

From a PowerShell terminal at the repository root:

```powershell
.\release.ps1 -Help
.\release.ps1 extension -Plan -Label friends-a
.\release.ps1 desktop -Doctor -Platform windows
.\release.ps1 extension -Label friends-a
.\release.ps1 cli -Platform windows -Label friends-a
.\release.ps1 desktop -Platform both -WslDistro Ubuntu-24.04 -WslUser vaults-dev -Label friends-a
.\release.ps1 server -Label friends-a
```

The default source is committed `HEAD`. Commit the application work you intend
to distribute, then select that commit explicitly when needed:

```powershell
.\release.ps1 desktop -Ref <commit-or-tag> -Platform windows -Label desktop-test-b
```

Uncommitted files are excluded and never modified or committed by the release
command. A build extracts a fresh Git archive at the resolved commit, so later
commits and edits in other chats cannot enter that build. Exported snapshots
and stage files stay in the release cache, not the development checkout.

`-Plan` reads Git metadata and prints inputs, fingerprint, version and intended
outputs; it creates no build/output directories. `-Doctor` checks tools and
native prerequisites. Checks run by default on every cache miss; there is no
skip-checks option in this first pass.

## Labels and versions

Finished artifacts are grouped by the numeric version embedded in each package.
`-Label` is a safe, opaque build name such as `friends-a`. If omitted, the tool
generates a unique commit/timestamp label. Labels are not interpreted as semantic
versions, tags or compatibility claims.

`-Version` is optional **numeric package metadata** required by Windows/Tauri and
browser formats. Without it, the selected snapshot's existing component version
is used: desktop Tauri config, CLI Cargo workspace, extension browser manifest,
or server package.json. An existing product/version/platform directory is never overwritten. For another
build in the same output root, advance the package version; a new label alone
does not create another copy. Explicit overrides use `X.Y.Z`; the extension additionally
accepts `X.Y.Z.W`. Browser versions cannot be all zero. A future public numbering
scheme can be implemented without changing the meaning of the opaque label.

```powershell
.\release.ps1 extension -Label browser-friends-b -Version 0.1.2
.\release.ps1 cli -Label terminal-friends-b -Version 0.0.1
```

Extension overrides change only the staged browser manifest. CLI overrides are
stamped at compile time and checked against the executable's `--version`.
Desktop overrides stamp installer metadata and its bundled CLI. Repository
version files and Cargo.lock are left alone. Server overrides identify the
distribution archive; the current server API exposes no release-version endpoint.

## Products and contents

| Product | Output | Build platforms |
| --- | --- | --- |
| desktop | Windows NSIS setup EXE, or Linux Debian and AppImage installers; embeds CLI/native host needed by desktop's connector | `windows`, `linux`, `both`, or `native` |
| cli | Independent CLI/native-host archive and the registration script for that OS; no desktop binary | Same native platforms |
| extension | Chromium runtime ZIP with manifest, JS, HTML and assets; tests and type declarations excluded | Portable; omit `-Platform` |
| server | Offline application/web, PostgreSQL and OpenSSL image TAR; Compose, operator/installer helpers and recovery instructions | Linux amd64 containers on Windows or Linux; omit `-Platform` |

Desktop normally has no extra portable desktop ZIP; use the independent CLI
archive if that is what the recipient needs. Each output includes a product
README, adopted source and commercial license agreements, `SHA256SUMS`, `release.json`, and a
standalone `verify-release.mjs`. Build config, test sources, source archives,
dependency folders and compiler output directories stay in the cache.

Rust client executables and cryptographic WASM are compiled. Desktop/web frontend
assets are bundled, while extension JavaScript and server Node modules remain
readable runtime code. Images and bundling do not conceal that code. Server Compose
YAML, installer scripts and user instructions are required distribution files;
development workflow YAML, tests and the full source checkout are excluded.

Example default output layout:

```text
C:\Projects\127Vaults-Releases\
  release-index.json
  cache\...  (private build and deployment state)
  desktop\0.2.0\windows\...
  desktop\0.2.0\linux\...
  cli\0.2.0\windows\...
  extension\0.2.0\chromium\...
  server\0.2.0\linux-amd64\...
```

Finished artifacts use `<product>/<packageVersion>/<platform>`. Every completed
directory is immutable: rerunning the same product/version/platform fails instead
of overwriting it, even with a different label. Choose a new numeric version. The independent release index
records each product's actual build commit, requested commit, package version,
input fingerprint and reuse state. Products can have different labels, versions
and build commits without pretending to be one matching repository-wide release.

## Reuse and caches

The tool fingerprints the selected product's committed files, shared dependencies,
checks, install instructions and license agreements. The packaging engine, numeric
package version, Node runtime and target platform also enter the cache key. A
new commit touching another product can reuse a previously verified artifact.
Labels remain build metadata and do not enter that key. A separate output root
can reuse exactly the same bytes for another handoff of an existing version.

```powershell
.\release.ps1 extension -Label handoff-one
.\release.ps1 extension -Label handoff-two
# The second command reuses the verified artifact if its inputs are unchanged.
.\release.ps1 extension -Label handoff-three -Force
```

On reuse, every cached file is hash-checked. The release records the original
`sourceRevision` and separately records `requestedSourceRevision`; it does not
relabel old bytes as a newly compiled commit. Corruption fails closed before
delivery. `-Force` rebuilds and creates a new cache object without deleting the
corrupt or older one. Completed releases are preserved.

On a cache miss, the pnpm content store, Cargo target directory, Cargo registry,
container build layers and Tauri helper caches remain available. Dependencies
are installed with the frozen lockfile in the fresh snapshot, using the shared
pnpm store. A first build on a new cache still requires downloads and compilation.
An unchanged artifact hit skips dependency installation and compilation entirely.

For an intentional server base-image refresh:

```powershell
.\release.ps1 server -Label server-base-refresh -RefreshBaseImages
```

This forces a rebuild and pulls the Node bases as well as the bundled PostgreSQL
and OpenSSL images. Normal reuse retains the reviewed artifact bytes. Inner
server manifests record the actual saved image IDs, and release-specific image
tags preserve the development `:test` tag.

The dependency allowlists are in `scripts/release/plan.mjs`. When adding a new
shared import, update that product's input list and its dependency tests. These
are conservative source fingerprints, not a claim of a fully automatic build
graph or cross-version API compatibility proof. Shared Rust changes affect native
clients; shared UI/passkey metadata changes also affect the desktop/server users
of those modules. Extension popup-only edits need not rebuild native clients.

## Windows and Linux workers

Windows builds run locally. For Linux targets from Windows, the tool invokes the
selected WSL distribution and user, reads the **same committed Windows repository**,
and exports it into a Linux-native cache. You do not need to synchronise a second
Linux checkout. Rust targets and dependencies are not shared between Windows and
Linux. Linux artifacts are delivered into the common Windows output directory.

Defaults: WSL `Ubuntu-24.04`, that distribution's default user, Windows cache
`~/.127vaults-release-cache`, and the Linux worker's own directory with the same
name. Use an unprivileged Linux development user. Select external directories:

```powershell
.\release.ps1 desktop -Platform both -Label cross-platform-a `
  -OutputRoot C:\127Vaults-Releases `
  -CacheRoot C:\127Vaults-Release-Cache `
  -WslUser vaults-dev -LinuxCacheRoot /home/vaults-dev/vaults-release-cache
```

Cache and output roots must be outside the checkout, separate from one another.
Release cache locks serialize native builds so simultaneous calls cannot overwrite
shared Cargo/Tauri artifacts. A separate short lock protects release-index updates.
A crashed process may leave a lock file. Inspect its PID/host and confirm no build
is active before removing that specific lock; the tool never guesses that another
process's lock is safe to delete. Cache cleanup is manual in this first pass.

Build failures retain `attempts/<id>/plan.json`, source/stage files and
`failure.json` for diagnosis. No complete release is published after failed
checks. Capture terminal logs with PowerShell `Tee-Object` if you need a transcript.

## Verify and future CI

```powershell
.\release.ps1 -Verify C:\Projects\127Vaults-Releases\extension\0.2.0\chromium
```

Recipients without the repo can run `node verify-release.mjs .` inside a supplied
release directory. The verifier checks file sizes/hashes, the checksum list, and
unexpected files or symlinks. As these builds are unsigned, obtain the checksum
through a trusted sender channel; this is file integrity, not publisher identity.

On a native Linux host, or in future CI, use the same Node engine with a JSON
request containing `product`, `repository`, `platform`, `label` and optional roots:

```sh
node scripts/release/release.mjs --config release-request.json
```

The PowerShell wrapper passes that same request through stdin. GitHub Actions
can eventually call the wrapper/engine and upload its verified product artifacts.
No runner registration, GitHub authentication, publishing or release catalogue
updates are included in this first pass.

## Acceptance boundaries

Checks are product-specific: extension syntax/tests; native client library tests
and executable/host probes; desktop type/native/frontend checks and tests;
server/web checks/tests, fresh WASM bindings and installer/operational tests.
Packaging does not launch or enrol the desktop, start a data-bearing server, or
modify browser registrations. It does not install host prerequisites automatically.

All outputs remain unsigned private-test distributions. The included policy is
not an actual public release license. Clean-host installation, native Linux server
secret permissions, Docker runtime acceptance, full GUI/keyring/native messaging
acceptance, signing and compatibility version ranges remain separate work. API v1
and native messaging v1 metadata are informational; no unchosen minimum-server
version is fabricated. Existing legacy `package:local` and `package:assemble`
commands remain available for the earlier test handoff format.

Local retention: keep the currently published artifacts in the release tree. Move
superseded candidates and older versions into a private holding archive with a
move inventory; retain their original manifests and checksums. Update local
catalogue paths and the release index when relocating finished artifacts. Version
0.x does not remove the need to preserve recovery evidence. Never publish a
relocation of local paths as a new release. The `cache/` directory is private build
and deployment state, not a finished artifact directory.

On this Windows workstation, the default home cache path is a compatibility
junction to `C:\Projects\127Vaults-Releases\cache`. Keep using the default
logical cache path so existing saved records remain valid. Do not publish or
share the entire release root: only select finished product/version directories.

## GitHub release notes

After deployment and local verification, push the committed release source to the
configured private GitHub origin. For a standard package release, include the
release output root so installers and checksums are attached as required:

```powershell
node scripts/release/github.mjs v0.1.13 <full-build-commit> docs/release/0.1.13.md --plan C:/Projects/127Vaults-Releases
node scripts/release/github.mjs v0.1.13 <full-build-commit> docs/release/0.1.13.md --publish C:/Projects/127Vaults-Releases
```

The command uses the configured Git credential helper without printing its token,
requires a private repository and an existing remote source commit, and refuses
to overwrite a differing release. Repeat it to verify an identical published
release. Public notes live in the release-notes section of the Downloads page;
commit that page before building so the combined deployment includes it.

To attach the verified Windows/Linux standalone installers and a combined checksum
file to the same release, append the existing release output root to either
command (for example, `C:/Projects/127Vaults-Releases`). The command supports
notes-only operation without this argument, but that does not complete a standard
package release. It does not upload the server, desktop, CLI or extension packages. Both installer
manifests and archive hashes must match the release version and source commit.
Existing assets must match GitHub's SHA-256 digest, size and uploaded state;
differing assets are never deleted or overwritten. Upload responses are verified
the same way. Repeating the command verifies and reuses matching attachments.
The attachment command preserves existing notes except for correcting the old
notes-only release sentence. Assets retain the private repository's visibility.

## Release monitoring handoff

For future full installer/package publications, prepare, check, commit and push
release source and notes, then dispatch `.github/workflows/release-publish.yml`
on main with the coordinated version. Give the user the Actions run link and
ask them to monitor it. Do not poll, watch or track the run's progress; the user
will report failures. Dispatch is a handoff, not proof of publication success.
The workflow must still perform all release gates and retain verification receipts.
