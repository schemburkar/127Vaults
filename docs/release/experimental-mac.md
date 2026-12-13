# Experimental Mac release assets

The local Intel Mac builds Desktop and the installer with the normal product gates. The Windows workstation verifies that pair and builds the Windows and Linux packages. GitHub’s `macos-15` Apple Silicon runner then builds native ARM Desktop and installer packages from the same source and version. It runs package checks and uses the separate Mac workflow for full ARM tests. The Apple Silicon handoff is encrypted and the workstation verifies its provenance and checksums before sealing the coordinated set. Admin and Manage serve the Mac packages through the protected catalogue. After production approval, GitHub Releases receives both pairs with checksums.

The Desktop build explicitly opts into ad-hoc signing and skips notarization. Normal Mac distribution continues to require Developer ID signing and notarization credentials. Both experimental packages use production namespaces so a clean installation can exercise the real setup flow. Development profiles and credentials remain separate.

Choose the matching download for your Mac. Intel uses `macos-x64` and Apple Silicon uses `macos-arm64`. Desktop targets macOS 13 or newer. On Apple Silicon, use the installer to connect to an existing server. Local hosting requires a supported AMD64 host. Find installation, checksum and macOS approval instructions in the [Mac setup guide](https://127vaults.com/setup-guide#macos).

Build locally on an Intel Mac with the pinned Node, pnpm and Rust tools using `node scripts/release/experimental-mac.mjs X.Y.Z /absolute/output/root`. The output root must be outside the checkout and separate from the release cache. Verify downloaded packages with `node scripts/release/experimental-mac.mjs verify /absolute/output/root X.Y.Z SOURCE_COMMIT macos-x64`. Use `macos-arm64` when verifying the Apple Silicon pair.

Local dev launchers keep their existing namespace rules. The websites-only workflow keeps its existing commands and has no dependency on Mac builds. CodeQL results for all configured languages at the exact release source must pass the publication gate, with open findings reviewed and resolved before publication. Receipts remain in the release run directory and the verified Mac release manifests.

For an already checksum-verified extracted installer blocked by quarantine, use
`xattr -d com.apple.quarantine ./127vaults-install` on that file only, then run it.
Do not disable Gatekeeper or recursively remove quarantine. New private vault certificates use conventional P-384 authentication for browser
compatibility. Explicit strict PQ and older ML-DSA installations are preserved;
Keychain import cannot add a missing signature algorithm. Use Desktop's native first-owner form with the verified
connection file and the installer's local code. The standalone CLI is currently
packaged for Windows/Linux; Mac users use the Desktop native ceremony.

## First run and resume

The installer verifies the Desktop ZIP and extracts `127Vaults Desktop.app`
inside its per-package installation directory. It checks the bundle signature
and executable before offering to launch it. Run
`./127vaults-install --local-server setup` to resume a previous setup using the
recorded package and server identity. The terminal shows the actual Server
Admin and vault URLs. Use the public `.127vaults-server` file for Desktop.
The separate CA certificate is for browser trust.

If the server needs its first owner, copy the one-time code, confirm the
connection in Desktop and create the account. Return to the installer to
check the server. An existing owner can sign in directly. For troubleshooting,
set `VAULTS_INSTALL_VERBOSE=1` to show server stage output in the terminal.
Keep terminal history private and never share the owner code.
