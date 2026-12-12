import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newDirectory, directoryQuery, directoryView, detailsView, date, reviewQueue } from '../admin/directory.js';

test('directory requests carry only the active directory filters', () => {
  const directory = newDirectory();
  directory.page = 3;
  directory.filters = { q: 'Alice & Bob', status: 'active', role: 'user', protection: 'software', accountId: 'account', pageSize: 50 };
  const users = new URLSearchParams(directoryQuery('users', directory));
  assert.deepEqual(Object.fromEntries(users), { page: '3', pageSize: '50', sort: 'newest', q: 'Alice & Bob', status: 'active', role: 'user' });
  const devices = new URLSearchParams(directoryQuery('devices', directory));
  assert.equal(devices.get('accountId'), 'account');
  assert.equal(devices.has('role'), false);
});

test('review queue links to specific recipient and active device states, with unknown counts explicit', () => {
  const view = reviewQueue({ invitations: { pending: 2, expired: 3 }, devices: { rotationRequired: 4, stale: 1, unknownProtection: 5 }, backup: { state: 'unknown' } });
  assert.match(view, /data-inspect="invitations" data-status="expired"/);
  assert.match(view, /data-inspect="devices" data-status="active" data-credential="rotation_required"/);
  assert.match(view, /data-protection="unknown"/);
  assert.match(view, /Backup freshness/);
  assert.match(reviewQueue({}), /Review counts unavailable/);
  const none = reviewQueue({ invitations: { pending: 0, expired: 0 }, devices: { rotationRequired: 0, stale: 0, unknownProtection: 0 }, backup: { state: 'current' } });
  assert.match(none, /No invitation or device follow-ups/);
});

test('directory and detail templates escape search, account and device metadata', () => {
  const hostile = '\"><img src=x onerror=alert(1)> & <script>alert(1)</script>';
  const directory = newDirectory();
  directory.filters.q = hostile;
  directory.error = hostile;
  directory.data = { users: [{ id: hostile, username: hostile, displayName: hostile, email: hostile, status: hostile, role: hostile, deviceCount: 0 }], total: 1, page: 1, pageSize: 25, pageCount: 1 };
  const html = directoryView('users', directory);
  assert.doesNotMatch(html, /<img|<script|aria-label="View account details for "><|value=""><img/i);
  assert.match(html, /&lt;img/);
  assert.match(html, /Email unverified/);
  const details = detailsView('devices', { id: hostile, accountId: hostile, username: hostile, displayName: hostile, status: hostile, protection: hostile });
  assert.doesNotMatch(details, /<img|<script/i);
  assert.match(details, /&lt;img/);
});

test('empty, loading, outage and unfiltered directories have distinct guidance', () => {
  const directory = newDirectory();
  directory.loading = true;
  assert.match(directoryView('users', directory), /Loading users…/);
  directory.loading = false;
  directory.data = { users: [], total: 0, page: 1, pageSize: 25, pageCount: 1 };
  assert.match(directoryView('users', directory), /No accounts yet/);
  directory.filters.q = 'none';
  assert.match(directoryView('users', directory), /No matching users/);
  directory.error = 'Cannot reach the server.';
  assert.match(directoryView('users', directory), /last loaded results/);
  directory.data = null;
  assert.match(directoryView('users', directory), /Results are unavailable/);
});

test('details expose full identifiers and revocation metadata without invalid dates', () => {
  assert.equal(date('not-a-date'), 'Not available');
  assert.equal(date(null), 'Not available');
  const html = detailsView('devices', { id: 'full-device-id', accountId: 'full-account-id', username: 'alice', status: 'revoked', protection: 'unknown', credentialState: 'rotation_required', revokedAt: '2026-10-10T00:00:00Z' });
  assert.match(html, /value="full-device-id"/);
  assert.match(html, /full-account-id/);
  assert.match(html, /Rotation required/);
  assert.match(html, /Revoked \/ replaced/);
  assert.match(html, /unknown means it has not been classified/);
});

test('invitations show recipient states and safe full record IDs', () => {
  const directory = newDirectory();
  const item = { id: 'record-id', email: '\"><img src=x>', createdBy: '<owner>', status: 'expired' };
  directory.data = { invitations: [item], total: 1, page: 1, pageSize: 25, pageCount: 1 };
  const view = directoryView('invitations', directory);
  assert.match(view, /1 invitation recipient/);
  assert.match(view, /Expired/);
  assert.match(view, /an invitation may cover several recipients/);
  assert.doesNotMatch(view, /<img|<owner>/);
  const details = detailsView('invitations', item);
  assert.match(details, /Full invitation ID/);
  assert.match(details, /value="record-id"/);
  assert.doesNotMatch(details, /<img|<owner>|details-devices/);
});

test('backup warning and independent dates remain visible without rendering raw operator text', async () => {
  const { maintenanceHistory } = await import('../admin/directory.js');
  const at = '2026-12-10T10:00:00.000Z';
  const backup = {
    state: 'failed', needsReview: true, nextAction: '<private> review',
    history: {
      backup: { verifiedAt: at, schemaVersion: 12, attemptAt: at, outcome: 'success' },
      restore: { verifiedAt: null, schemaVersion: null, attemptAt: at, outcome: 'failed' },
    },
  };
  const history = maintenanceHistory(backup);
  assert.match(history, /Database backup/);
  assert.match(history, /Restore rehearsal/);
  assert.match(history, /Succeeded on/);
  assert.match(history, /Failed on/);
  assert.match(history, /No record/);
  assert.match(history, /Dates alone/);
  assert.match(history, /&lt;private&gt;/);
  assert.doesNotMatch(history, /<private>/);
  assert.equal(maintenanceHistory({}), '');
  const queue = reviewQueue({ backup });
  assert.match(queue, /Review backups/);
  assert.match(queue, /&lt;private&gt;/);
});

test('printable recovery checklist is generated from a strict allowlist', async () => {
  const { recoveryChecklist, recoveryChecklistView } = await import('../admin/directory.js');
  const report = recoveryChecklist({
    lastBackupAt: '2026-12-10T13:00:00+05:30',
    lastRestoreCheckAt: '2026-12-11T10:30:00Z',
    state: 'failed',
    detail: 'SENSITIVE filename', nextAction: 'SENSITIVE operator note',
    history: { backup: { username: 'SENSITIVE' } },
    serverUrl: 'https://SENSITIVE.invalid', installationId: 'SENSITIVE',
  }, '2026-12-12T00:00:00Z');
  assert.match(report, /2026-12-10T07:30:00.000Z/);
  assert.match(report, /2026-12-11T10:30:00.000Z/);
  assert.match(report, /maintenance attempt failed/);
  assert.match(report, /different archives/);
  assert.doesNotMatch(report, /SENSITIVE/);
  assert.equal(report.match(/\[ \]/g).length, 8);
  assert.match(recoveryChecklistView(), /Save printable checklist/);
  const missing = recoveryChecklist({ lastBackupAt: 'SENSITIVE' }, null);
  assert.doesNotMatch(missing, /SENSITIVE/);
  assert.equal(missing.match(/No record/g).length, 3);
});

test('support summary uses coarse dates and fixed data, never passes through identifiers or errors', async () => {
  const { supportSnapshot, diagnosticPreview } = await import('../admin/directory.js');
  const input = {
    checkedAt: '2026-12-12T00:00:00Z', status: 'online', schemaVersion: 12, expectedSchemaVersion: 12,
    configuration: { tlsExpiresAt: '2026-12-25T00:00:00Z', smtpConfigured: true,
      subscriptionRefreshConfigured: false, operatorCount: 5, password: 'PRIVATE' },
    installationState: 'registered', installationId: 'PRIVATE', users: ['PRIVATE'],
    license: { serverAddress: 'PRIVATE' },
    backup: { lastBackupAt: '2026-12-10T10:20:00Z', lastRestoreCheckAt: '2026-11-01T00:00:00Z',
      state: 'recorded', detail: 'PRIVATE', needsReview: true },
  };
  const snapshot = supportSnapshot(input);
  assert.deepEqual(snapshot, {
    formatVersion: 1, service: 'online', schemaVersion: 12, expectedSchemaVersion: 12,
    installation: 'registered', certificate: 'expires within 30 days',
    enrollmentEmailConfigured: true, subscriptionRefreshConfigured: false,
    backup: { state: 'recorded', lastVerified: 'under a week', lastRehearsal: 'over 30 days', needsReview: true },
  });
  const preview = diagnosticPreview(input);
  assert.doesNotMatch(preview, /PRIVATE|2026-|operatorCount/);
  const invalid = supportSnapshot({ status: 'PRIVATE', schemaVersion: 'PRIVATE', backup: { state: 'PRIVATE' } });
  assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE/);
  assert.equal(invalid.certificate, 'unknown');
  assert.equal(invalid.schemaVersion, null);
  assert.equal(invalid.backup.lastVerified, 'unknown');
});
