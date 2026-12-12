/** Local evidence only. This does not authenticate or contact the server. */
export type OfflineSnapshot = {
  activeVaultCount: number;
  vaultCount: number;
  pending: number;
  conflicts: number;
  syncErrors: number;
  unverifiedAcknowledgements: number;
  peerTrustRequired: boolean;
  offlineRecordPresent: boolean;
  online: boolean;
  lastVerifiedSyncAt: number | null;
};

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function offlineSnapshot(value: unknown): OfflineSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const {
    activeVaultCount, vaultCount, pending, conflicts, syncErrors, unverifiedAcknowledgements,
    peerTrustRequired, offlineRecordPresent, online, lastVerifiedSyncAt,
  } = value as Record<string, unknown>;
  if (!count(activeVaultCount) || !count(vaultCount) || activeVaultCount > vaultCount ||
      !count(pending) || !count(conflicts) || !count(syncErrors) || syncErrors > vaultCount ||
      !count(unverifiedAcknowledgements) || typeof peerTrustRequired !== "boolean" ||
      typeof offlineRecordPresent !== "boolean" || typeof online !== "boolean" ||
      !(lastVerifiedSyncAt === null || count(lastVerifiedSyncAt))) return null;
  return {
    activeVaultCount, vaultCount, pending, conflicts, syncErrors, unverifiedAcknowledgements,
    peerTrustRequired, offlineRecordPresent, online, lastVerifiedSyncAt,
  };
}

export function preparationSteps(snapshot: OfflineSnapshot, now = Date.now()) {
  const actions: string[] = [];
  const verifiedAt = snapshot.lastVerifiedSyncAt && snapshot.lastVerifiedSyncAt <= now / 1000
    ? new Date(snapshot.lastVerifiedSyncAt * 1000) : null;

  if (snapshot.peerTrustRequired) actions.push("Confirm the server identity with your administrator before reconnecting.");
  if (!snapshot.offlineRecordPresent) actions.push("Complete an online unlock here. No local unlock record was found.");
  if (!snapshot.activeVaultCount) actions.push("Connect and sync the vaults you need. No active local vaults were found.");
  else if (!verifiedAt) actions.push("Check the device clock and sync again. A verified sync time is missing or in the future.");
  if (snapshot.conflicts) actions.push("Review conflicting changes below before switching devices.");
  if (snapshot.unverifiedAcknowledgements) actions.push("Reconnect to the trusted server to verify acknowledged changes.");
  if (snapshot.syncErrors) actions.push("Retry sync and review any remaining errors.");
  if (snapshot.pending) actions.push("Sync this device before relying on another. Queued changes may exist only here.");
  if (!snapshot.online) actions.push("Reconnect to receive changes from other devices.");
  return { actions, verifiedAt };
}
