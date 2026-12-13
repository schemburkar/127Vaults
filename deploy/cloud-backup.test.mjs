import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { backupFiles, downloadCloudBackup, uploadCloudBackup, validateCloudDestination } from './cloud-backup.mjs';
import { maintenanceWizard, runScheduledBackup, validateMaintenance } from './maintenance.mjs';

const execute = promisify(execFile);
const operator = resolve(import.meta.dirname, '..', 'server.mjs');

async function fixture(t, type) {
  const root = await mkdtemp(join(tmpdir(), '127vaults-cloud-backup-'));
  t.after(async () => {
    assert.equal(resolve(root).startsWith(resolve(tmpdir()) + sep), true);
    await rm(root, { force: true, recursive: true });
  });
  const bundle = join(root, 'bundle'), privateDir = join(root, 'private'), keyFile = join(root, 'key');
  const installationId = randomUUID(), objects = new Map(), calls = [];
  const destination = 'fixtures:encrypted-backups/vaults';
  await mkdir(bundle);
  await mkdir(join(privateDir, 'output'), { recursive: true });
  await writeFile(join(bundle, '.env'), `VAULTS_PROJECT=vaults-test-123456abcdef\nVAULTS_TLS_DIR=${privateDir}\n`);
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const config = { version: 1, bundle, destination: join(root, 'backups'), keyFile, engine: 'podman', hour: 2, minute: 30, cloudDestination: destination };
  const run = async (program, args) => {
    calls.push({ program, args });
    if (program === 'rclone') {
      if (args[0] === 'listremotes') return `fixtures:   ${type}`;
      if (args[0] === 'lsjson') {
        const contents = objects.get(args[2]);
        if (!contents) throw Error('Provider object missing');
        return JSON.stringify({ IsDir: false, Size: contents.length });
      }
      assert.equal(args[0], 'copyto');
      const [source, target] = args.slice(-4, -2);
      if (source.startsWith('fixtures:')) await writeFile(target, objects.get(source), { flag: 'wx' });
      else objects.set(target, await readFile(source));
    } else if (args[1] === 'envelope') {
      return (await execute(program, [operator, ...args.slice(1)])).stdout;
    } else if (args[0] === 'ps') {
      return args.includes('label=com.docker.compose.service=server') ? 'a'.repeat(12) : 'b'.repeat(12);
    } else if (args.includes('status')) {
      return JSON.stringify({ installationId, schemaVersion: 12 });
    } else if (args.includes('psql')) {
      return installationId;
    } else if (args.includes('backup')) {
      const role = args[1] === 'database' ? 'database' : 'identity';
      const input = join(root, `${role}-${randomUUID()}.fixture`);
      await writeFile(input, randomBytes(32));
      await execute(process.execPath, [operator, 'envelope', 'seal', '--input', input, '--output', args[args.indexOf('--output') + 1], '--key-file', keyFile,
        '--database', role, '--server-id', installationId]);
    }
    return '';
  };
  return { root, bundle, privateDir, keyFile, installationId, destination, objects, calls, config, run };
}

for (const type of ['s3', 'azureblob']) {
  test(`${type} backup publishes the authenticated manifest last and restores a matched pair`, async t => {
    const f = await fixture(t, type);
    const backup = await runScheduledBackup(f.config, { run: f.run });
    const snapshot = basename(backup), prefix = `${f.destination}/${snapshot}`;
    assert.deepEqual([...f.objects.keys()], [...backupFiles, 'manifest.vaults-backup'].map(name => `${prefix}/${name}`));
    const status = JSON.parse(await readFile(join(f.privateDir, 'output', 'maintenance-cloud-backup.json'), 'utf8'));
    assert.equal(status.provider, type);
    assert.equal(status.snapshot, snapshot);
    assert.equal(JSON.stringify(status).includes(f.destination), false);
    await assert.rejects(access(join(backup, 'cloud-manifest.json')));

    const freshBundle = join(f.root, 'fresh-bundle'), downloaded = join(f.root, 'download'), identity = join(f.root, 'new-identity');
    await mkdir(freshBundle);
    const answers = ['9', 'podman', identity, f.destination, snapshot, downloaded, f.keyFile, '127.0.0.1', '', 'YES'];
    await maintenanceWizard(freshBundle, { ask: async () => answers.shift(), run: f.run, log: () => {}, verify: async path => assert.equal(path, freshBundle) });
    assert.equal(answers.length, 0);
    assert.ok(f.calls.findIndex(call => call.args.includes('rehearse')) < f.calls.findIndex(call => call.args.includes('init')));
    assert.ok(f.calls.find(call => call.args.includes('--output-dir'))?.args.includes(f.installationId));
    for (const name of backupFiles) assert.deepEqual(await readFile(join(downloaded, name)), f.objects.get(`${prefix}/${name}`));
    await assert.rejects(access(join(downloaded, 'cloud-manifest.json')));

    const corrupt = Buffer.from(f.objects.get(`${prefix}/${backupFiles[1]}`));
    corrupt[0] ^= 1;
    f.objects.set(`${prefix}/${backupFiles[1]}`, corrupt);
    const input = { bundle: freshBundle, directory: join(f.root, 'corrupt'), destination: f.destination, snapshot, keyFile: f.keyFile };
    await assert.rejects(downloadCloudBackup(input, f.run), /authenticated backup pair/);
    const wrongKey = join(f.root, 'wrong-key');
    await writeFile(wrongKey, randomBytes(32), { mode: 0o600 });
    const before = f.calls.length;
    await assert.rejects(downloadCloudBackup({ ...input, directory: join(f.root, 'wrong'), keyFile: wrongKey }, f.run));
    assert.equal(f.calls.slice(before).filter(call => call.args[0] === 'copyto').length, 1, 'Authenticate the manifest before downloading archives');
  });
}

test('failed uploads retain the local pair and publish no completion marker', async t => {
  const f = await fixture(t, 's3');
  const fail = async (program, args, ...rest) => {
    if (program === 'rclone' && args[0] === 'copyto' && args.at(-3).endsWith('/identity.vaults-backup')) throw Error('provider response with private details');
    return f.run(program, args, ...rest);
  };
  await assert.rejects(runScheduledBackup(f.config, { run: fail }), /^Error: Cloud upload failed\. The encrypted backup pair is available/);
  const receipt = JSON.parse(await readFile(join(f.privateDir, 'output', 'maintenance-attempt.json'), 'utf8'));
  assert.equal(receipt.outcome, 'failed');
  assert.equal([...f.objects.keys()].some(name => name.endsWith('manifest.vaults-backup')), false);
  await assert.rejects(access(join(f.privateDir, 'output', 'maintenance-cloud-backup.json')));
  const database = f.calls.find(call => call.args[1] === 'database' && call.args[2] === 'backup');
  await access(database.args[database.args.indexOf('--output') + 1]);
  await assert.rejects(access(join(f.config.destination, 'maintenance.lock')));
});

test('cloud settings accept only a configured remote path and reject unrelated backends before uploading', async t => {
  const f = await fixture(t, 'local');
  assert.equal(validateMaintenance(f.config).cloudDestination, f.destination);
  for (const value of [null, 'https://blob.example/private?sig=test', ':s3:private', 'remote:bucket/../other', '--config:bucket']) {
    assert.throws(() => validateCloudDestination(value), /configured rclone remote/);
  }
  const snapshot = '2026-12-13T00-00-00-000Z-' + randomUUID();
  const directory = join(f.root, snapshot);
  await assert.rejects(uploadCloudBackup({ ...f, directory }, f.run), /S3 or Azure Blob Storage backend/);
  assert.deepEqual(f.calls.map(call => call.args[0]), ['listremotes']);
});
