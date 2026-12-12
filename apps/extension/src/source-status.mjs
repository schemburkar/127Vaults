export function sourceStatus(source, locale = undefined) {
  if (!source) return '';
  if (!source.active && !source.localUnlocked) return 'Local vault locked';
  const mode = source.id === 'desktop' ? 'Desktop vault on this device' : source.online ? 'Client unlocked; server not checked' : 'Offline copy; may be stale';
  const seconds = source.sync?.lastVerifiedSyncAt;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > Date.now() / 1000) return `${mode} · sync time unknown`;
  return `${mode} · last synced ${new Date(seconds * 1000).toLocaleString(locale)}`;
}

export function freshnessAdvice(source, now = Date.now()) {
  if (!source || !source.active && !source.localUnlocked) return '';
  const client = source.id === 'desktop' ? 'Desktop' : 'the CLI';
  const sync = source.sync;
  const positive = value => Number.isSafeInteger(value) && value > 0;
  if (sync?.peerTrustRequired === true) return 'Check server identity in ' + client + ' before reconnecting.';
  if (positive(sync?.conflicts)) return 'Conflicting changes. Review them in ' + client + ' before choosing a sign-in.';
  if (positive(sync?.unverifiedAcknowledgements)) return 'Some changes still need verification. Reconnect and sync in ' + client + '.';
  if (positive(sync?.syncErrors)) return 'Sync errors reported. Retry sync in ' + client + ' to check for newer sign-ins.';
  if (positive(sync?.pending)) return 'Changes are waiting to sync. Sync in ' + client + ' before switching devices.';
  if (source.online === false) return 'Offline copy. Reconnect and sync in ' + client + ' to get newer sign-ins.';
  if (!positive(sync?.lastVerifiedSyncAt) || sync.lastVerifiedSyncAt > now / 1000) {
    return 'Sync time unavailable. Check the clock and sync in ' + client + '.';
  }
  if (now - sync.lastVerifiedSyncAt * 1000 >= 86400000) {
    return 'Last verified sync was at least a day ago. Sync in ' + client + ' to check for updates.';
  }
  return '';
}
