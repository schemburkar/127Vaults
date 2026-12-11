# Mac test-installation cleanup — 2026-12-11

The user explicitly authorized permanently deleting both Mac test server databases
and all 127Vaults client data while preserving backups. Cleanup was performed only
on sharayu@192.168.68.63. No hosted Manage purchase, entitlement or setup binding was
retired, reset or modified; no publication or push was performed.

Removed the six containers belonging to vaults-test-d32bd6de7001 and
vaults-test-d645f3877679, their exact postgres-data volumes and owned networks.
Removed the installed Desktop apps/profiles, installer state/identities, WebKit/cache
and preferences, old downloaded test installers/server bundles, public connection
files, and the two Chrome IndexedDB stores for the local test vault origins. No
other Docker containers, volumes, networks or browser profiles were pruned. Matching
processes were closed first. Five known profile-owned Keychain credential targets
were checked and were absent. No other saved passwords were inspected or deleted.

Preserved ~/.127vaults (recovery settings and matching backup keys) and
~/127vaults-v028-upgrad-backup/database.vaultbak plus identity.vaultbak. Six existing
backup/recovery files were compared before and after cleanup and were unchanged.
Backup digests were used in memory only; no keys/passwords were printed. The hosted
Manage recovery-code download and developer source/build caches were also preserved.

Final checks found no owned containers, database volumes or networks, and no
listeners on 12780 or 12781. Both cached web-vault stores were removed; none were
deferred. No further client profiles were found in the checked Mac development or
namespace locations.

## Remaining local administrator step

Two exact old test CA fingerprints are in the System keychain. Removing these
requires local Mac administrator authentication, which was unavailable through
noninteractive SSH. Their removal is pending, not reported as completed:

- 605DEBE87CCE69004C912D0C2441BCEC60662F54B2FC10B053AB2DC3B837586D
- 70011CAEC6F15909072A3719AB35E7FC1AB500A57FC1F807C9DC5DF4AA64B7A3

The reviewed removal command is on the Mac at
~/127vaults-cleanup-receipts-20261211/Remove old 127Vaults test certificates.command.
It requests the administrator password locally with sudo, checks the exact
fingerprints and removes only those entries and their trust settings. It does not
change Gatekeeper or unrelated certificate roots.

## Script and verification

scripts/ops/cleanup-mac-test-installations.mjs records an explicit allowlisted plan,
checks Docker ownership labels and exact IDs, rejects broad/home/backup paths and
redirected targets, preserves nested backup artifacts, and keeps a progress receipt
so interrupted cleanup can resume. It requires a Node executable outside cleanup
targets. Its argument-safety tests and JavaScript syntax checks passed. The dev
launcher and both publication workflows retain the same commands and are unaffected
by this Mac-only operational script; their entrypoint syntax was rechecked.

Mac receipt: ~/127vaults-cleanup-receipts-20261211/cleanup.json.
Local receipt: .tools/verification/setup-2026-12-11/mac-cleanup-receipt.json.
A verified=true receipt means the data/container removal and preserved-backup checks
passed; certificatesDeferred separately records the unfinished System-keychain step.

Reinstall must use the corrected candidate/release packages. Reinstalling public
0.1.28 would restore the old behavior. A new server identity also requires an eligible
fresh/replacement Manage setup link; deleting local data does not reset an existing
hosted license binding.
