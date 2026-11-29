# Experimental Intel Mac release assets

The coordinated release workflow builds Desktop and the meta-installer on GitHub's `macos-15-intel` runner from the dispatched source commit. It runs the normal product gates and packages both with the coordinated version. The Windows publication job verifies the downloaded artifact manifests, source commit, sizes and SHA-256 hashes before publication. GitHub receives both archives and a separate checksum list after the normal coordinated release gates pass.

The Desktop build explicitly opts into ad-hoc signing and skips notarization. Normal Mac distribution continues to require Developer ID signing and notarization credentials. Both experimental packages use production namespaces so a clean installation can exercise the real setup flow. Development profiles and credentials remain separate.

Extract the Desktop ZIP and move the app into Applications. Extract the meta-installer archive and run `./127vaults-install --components server` in Terminal for server setup. The Mac Desktop ZIP is downloaded separately from GitHub in this release. macOS may block either package at first launch. Verify its checksum and approve it through System Settings → Privacy & Security → Open Anyway. The Mac requires macOS 13 or newer and an Intel processor. The server uses Docker Desktop and the existing Linux AMD64 image.

Build locally on an Intel Mac with the pinned Node, pnpm and Rust tools using `node scripts/release/experimental-mac.mjs X.Y.Z /absolute/output/root`. The output root must be outside the checkout and separate from the release cache. Verify downloaded packages with `node scripts/release/experimental-mac.mjs verify /absolute/output/root X.Y.Z SOURCE_COMMIT`.

Local dev launchers keep their existing namespace rules. The websites-only workflow keeps its existing commands and has no dependency on Mac builds. CodeQL results for all configured languages at the exact release source must pass the publication gate, with open findings reviewed and resolved before publication. Receipts remain in the release run directory and the Mac artifact's release manifests.
