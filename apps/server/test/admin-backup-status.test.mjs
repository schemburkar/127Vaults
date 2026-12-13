import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readAdminBackupStatus } from '../src/admin/backup-status.mjs';

test('backup status reports only bounded receipts from this installation', async t => {
  const directory = await mkdtemp(join(tmpdir(), '127v-admin-backup-status-'));
  t.after(async () => {
    await Promise.all(['database-backup.json', 'database-restore-rehearsal.json','maintenance-attempt.json', 'maintenance-cloud-backup.json'].map(name => unlink(join(directory, name)).catch(() => {})));
    await rmdir(directory);
  });
  const installationId = '18f5b79a-6cab-4ae2-8f2e-2f42b88a38bc';
  const now = new Date('2026-10-12T00:00:00.000Z');
  const receipt = { version: 1, installationId, schemaVersion: 10, completedAt: '2026-10-10T00:00:00.000Z' };
  const write = (name, value) => writeFile(join(directory, name), JSON.stringify(value));
  await write('database-backup.json', receipt);
  await write('database-restore-rehearsal.json', { ...receipt, installationId: 'different' });
  const status = await readAdminBackupStatus(directory, installationId, now);
  assert.equal(status.cloud, null);
  const snapshot = '2026-10-10T00-00-00-000Z-' + crypto.randomUUID();
  await write('maintenance-cloud-backup.json', { ...receipt, provider: 'azureblob', snapshot, destination: 'internal:private' });
  assert.deepEqual((await readAdminBackupStatus(directory, installationId, now)).cloud, {
    provider: 'azureblob', snapshot, uploadedAt: receipt.completedAt,
  });
  await write('maintenance-cloud-backup.json', { ...receipt, provider: 'azureblob', snapshot: '../unsafe' });
  assert.equal((await readAdminBackupStatus(directory, installationId, now)).cloud, null);
  assert.equal(status.state, 'recorded');
  assert.equal(status.lastBackupAt, receipt.completedAt);
  assert.equal(status.lastRestoreCheckAt, null);
  await write('maintenance-attempt.json',{...receipt,completedAt:'2026-10-11T00:00:00.000Z',outcome:'failed',operation:'backup',error:'never expose raw errors'});
  const failed=await readAdminBackupStatus(directory,installationId,now);
  assert.equal(failed.state,'failed');assert.equal(failed.lastBackupAt,receipt.completedAt);assert.ok(!JSON.stringify(failed).includes('never expose'));
  await write('maintenance-attempt.json',{...receipt,completedAt:'2026-10-11T00:00:00.000Z',outcome:'success',operation:'backup'});
  assert.equal((await readAdminBackupStatus(directory,installationId,now)).state,'recorded');
  await write('database-backup.json', { ...receipt, padding: 'x'.repeat(513) });
  await write('database-restore-rehearsal.json', { ...receipt, completedAt: '2026-10-13T00:00:00.000Z' });
  assert.equal((await readAdminBackupStatus(directory, installationId, now)).state, 'unknown');
  assert.equal((await readAdminBackupStatus(directory, installationId, now)).lastRestoreCheckAt, null);
});

test('independent maintenance history and recovery prompts', async t => {
  const directory = await mkdtemp(join(tmpdir(), '127v-history-'));
  const installationId = crypto.randomUUID();
  const now = new Date('2026-12-12T00:00:00.000Z');
  const files = new Set();
  t.after(async () => {
    for (const path of files) await unlink(path);
    await rmdir(directory);
  });
  const writeReceipt = async (name, days, fields = {}) => {
    const path = join(directory, name + '.json');
    files.add(path);
    await writeFile(path, JSON.stringify({
      version: 1, installationId, schemaVersion: 12,
      completedAt: new Date(now.getTime() - days * 86400000).toISOString(), ...fields
    }));
  };
  const status = () => readAdminBackupStatus(directory, installationId, now);
  await writeReceipt('maintenance-restore-attempt', 9, { operation: 'restore', outcome: 'failed' });
  await writeReceipt('maintenance-attempt', 7, { operation: 'backup', outcome: 'success' });
  assert.match((await status()).detail, /without a matching verification record/);
  await writeReceipt('database-backup', 7);
  const failed = await status();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.lastAttemptOperation, 'backup');
  assert.match(failed.detail, /Restore rehearsal failed/);
  assert.match(failed.detail, /7 days ago/);
  assert.match(failed.detail, /Review the schedule/);
  assert.match(failed.detail, /No verified restore/);
  await writeReceipt('database-restore-rehearsal', 31, { schemaVersion: 11 });
  const old = await status();
  assert.match(old.detail, /different database schema/);
  assert.match(old.detail, /predates/);
  assert.match(old.detail, /over 30 days/);
  await writeReceipt('database-restore-rehearsal', 1);
  await writeReceipt('database-backup', 2);
  const recovered = await status();
  assert.equal(recovered.state, 'recorded');
  assert.doesNotMatch(recovered.detail, /failed|Review the schedule|predates|different database schema|over 30 days/);
  await writeReceipt('maintenance-backup-attempt', 0, { operation: 'restore', outcome: 'failed' });
  assert.equal((await status()).state, 'recorded');
});
