import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

async function readReceipt(directory, filename, installationId, now) {
  let file;
  try {
    file = await open(join(directory, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!(await file.stat()).isFile()) return null;
    const bytes = Buffer.alloc(513);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead > 512) return null;
    const receipt = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.version !== 1 || receipt.installationId !== installationId || !Number.isSafeInteger(receipt.schemaVersion)
        || receipt.schemaVersion < 1 || typeof receipt.completedAt !== 'string') return null;
    const completed = new Date(receipt.completedAt);
    if (!Number.isFinite(completed.getTime()) || completed.toISOString() !== receipt.completedAt || completed > now) return null;
    return receipt;
  } catch {
    return null;
  } finally { await file?.close().catch(() => {}); }
}


const day = 86_400_000;

function latestAttempt(summary, specific, operation) {
  return [summary, specific]
    .filter(row => row?.operation === operation && ['success', 'failed'].includes(row.outcome))
    .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt))[0];
}

export async function readAdminBackupStatus(directory, installationId, now) {
  const [backup, restore, summary, backupAttempt, restoreAttempt, cloud] = await Promise.all([
    'database-backup.json', 'database-restore-rehearsal.json', 'maintenance-attempt.json',
    'maintenance-backup-attempt.json', 'maintenance-restore-attempt.json', 'maintenance-cloud-backup.json'
  ].map(name => readReceipt(directory, name, installationId, now)));

  const messages = [];
  let failureAction;
  let missingEvidence;
  let latest;
  const history = {};
  for (const [operation, specific, receipt, label] of [
    ['backup', backupAttempt, backup, 'Backup'],
    ['restore', restoreAttempt, restore, 'Restore rehearsal']
  ]) {
    const attempt = latestAttempt(summary, specific, operation);
    history[operation] = {
      verifiedAt: receipt?.completedAt ?? null,
      schemaVersion: receipt?.schemaVersion ?? null,
      attemptAt: attempt?.completedAt ?? null,
      outcome: attempt?.outcome ?? null,
    };
    if (!attempt) continue;
    if (!latest || Date.parse(attempt.completedAt) > Date.parse(latest.completedAt)) latest = attempt;
    if (attempt.outcome === 'failed' && (!receipt || Date.parse(attempt.completedAt) >= Date.parse(receipt.completedAt))) {
      const action = label + ' failed. Review local operator logs and rerun the ' + label.toLowerCase() + '.';
      failureAction ??= action;
      messages.push(action);
    } else if (attempt.outcome === 'success' && !receipt) {
      const action = label + ' reported success without a matching verification record. Check the receipt directory and rerun verification.';
      missingEvidence ??= action;
      messages.push(action);
    }
  }

  if (backup) {
    const days = Math.floor((now - Date.parse(backup.completedAt)) / day);
    const elapsed = days === 0 ? 'less than a day' : days === 1 ? 'one day' : days + ' days';
    messages.push('A verified database backup was recorded ' + elapsed + ' ago. Confirm the backup file is still available.');
    if (days >= 7) messages.push('At least a week has passed since the last recorded backup. Review the schedule and run a fresh backup.');
  } else {
    messages.push('No matching verified database backup is recorded.');
  }
  if (!restore) {
    messages.push('No verified restore rehearsal is recorded. Test a backup in isolation.');
  } else {
    if (backup && Date.parse(restore.completedAt) < Date.parse(backup.completedAt)) {
      messages.push('The last rehearsal predates the latest backup.');
    }
    if (backup && restore.schemaVersion !== backup.schemaVersion) {
      messages.push('The rehearsal and backup used different database schema versions. Rehearse with the latest backup.');
    }
    if (now - Date.parse(restore.completedAt) > 30 * day) {
      messages.push('The last rehearsal is over 30 days old. Schedule another isolated restore.');
    }
  }
  // Times alone cannot establish which archive a rehearsal restored.
  const failed = Boolean(failureAction);
  const needsReview = failed || !backup || !restore
    || now - Date.parse(backup.completedAt) >= 7 * day
    || now - Date.parse(restore.completedAt) > 30 * day
    || backup.schemaVersion !== restore.schemaVersion;
  return {
    history,
    cloud: cloud && ['s3', 'azureblob'].includes(cloud.provider)
      && typeof cloud.snapshot === 'string' && /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(cloud.snapshot)
      ? { provider: cloud.provider, snapshot: cloud.snapshot, uploadedAt: cloud.completedAt } : null,
    needsReview,
    nextAction: needsReview
      ? failureAction ?? missingEvidence ??
        (!backup ? 'Create a verified backup and keep the recovery key separately.'
          : now - Date.parse(backup.completedAt) >= 7 * day ? 'Check the backup schedule and create a fresh backup.'
          : 'Run an isolated restore rehearsal with a recent backup.')
      : 'Confirm you can locate the encrypted backup, the identity backup and the separately stored key.',
    state: failed ? 'failed' : backup ? 'recorded' : 'unknown',
    detail: messages.join(' '),
    lastBackupAt: backup?.completedAt ?? null,
    lastRestoreCheckAt: restore?.completedAt ?? null,
    lastAttemptAt: latest?.completedAt ?? null,
    lastAttemptOutcome: latest?.outcome ?? null,
    lastAttemptOperation: latest?.operation ?? null
  };
}
