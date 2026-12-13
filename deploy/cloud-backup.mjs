import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const manifestLabel = '127vaults-cloud-backup-manifest';
const manifestFile = 'manifest.vaults-backup';
const maxManifestBytes = 8192;
const maxArchiveBytes = 32 * 1024 ** 3;
export const backupFiles = ['database.vaults-backup', 'identity.vaults-backup'];
const installationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function validateCloudDestination(value) {
  if (typeof value !== 'string' || value.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}:[a-z0-9][a-z0-9.-]{1,61}[a-z0-9](?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,63}){0,8}$/.test(value)) {
    throw Error('Use a configured rclone remote in the form remote:bucket-or-container/optional-prefix.');
  }
  return value;
}

export function validateSnapshot(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw Error('Enter the snapshot ID shown by the backup wizard or Server Admin.');
  }
  return value;
}

async function cloudCommand(run, cwd, args) {
  try {
    return await run('rclone', [...args, '--log-level', 'ERROR'], cwd, { timeout: 7_200_000, maxBuffer: 16_384 });
  } catch {
    throw Error('Cloud storage request failed. Check rclone, the remote, credentials and storage permissions.');
  }
}

async function remoteType(run, cwd, destination) {
  const name = destination.split(':')[0];
  const remotes = await cloudCommand(run, cwd, ['listremotes', '--long']);
  const type = remotes.split(/\r?\n/).map(line => line.trim().split(/\s+/)).find(parts => parts[0] === name + ':')?.[1];
  if (type !== 's3' && type !== 'azureblob') throw Error('Configure the selected rclone remote with the S3 or Azure Blob Storage backend.');
  return type;
}

async function fileSize(path, max) {
  const info = await lstat(path);
  if (!info.isFile() || info.size < 1 || info.size > max) throw Error('Backup file size or type is invalid.');
  return info.size;
}

async function fingerprint(path) {
  const bytes = await fileSize(path, maxArchiveBytes);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes, sha256: hash.digest('hex') };
}

async function remoteSize(run, bundle, object, max) {
  const result = await cloudCommand(run, bundle, ['lsjson', '--stat', object]);
  const item = JSON.parse(result);
  if (item?.IsDir !== false || !Number.isSafeInteger(item.Size) || item.Size < 1 || item.Size > max) {
    throw Error('Cloud backup object is missing or exceeds the supported size.');
  }
  return item.Size;
}

async function download(run, bundle, object, path, limit, expected) {
  const bytes = await remoteSize(run, bundle, object, limit);
  if (expected && expected !== bytes) throw Error('Cloud backup object size does not match the authenticated manifest.');
  await cloudCommand(run, bundle, ['copyto', '--immutable', '--max-transfer', `${bytes + 1}B`, '--cutoff-mode', 'HARD', object, path]);
  if (await fileSize(path, limit) !== bytes) throw Error('Downloaded backup object size does not match.');
}

export async function uploadCloudBackup({ bundle, directory, destination, keyFile, installationId }, run) {
  const snapshot = validateSnapshot(basename(directory));
  const root = `${validateCloudDestination(destination)}/${snapshot}`;
  const provider = await remoteType(run, bundle, destination);
  const files = Object.fromEntries(await Promise.all(backupFiles.map(async name => [name, await fingerprint(join(directory, name))])));
  const plain = join(directory, 'cloud-manifest.json');
  const sealed = join(directory, manifestFile);
  await writeFile(plain, JSON.stringify({ version: 1, snapshot, installationId, files }), { flag: 'wx', mode: 0o600 });
  try {
    await run(process.execPath, ['server.mjs', 'envelope', 'seal', '--input', plain, '--output', sealed, '--key-file', keyFile,
      '--database', manifestLabel, '--server-id', installationId, '--required-version', '1'], bundle);
  } finally {
    await unlink(plain);
  }
  // The authenticated manifest is the completion marker. Upload it only after both archives.
  const useExistingBucket = provider === 's3' ? '--s3-no-check-bucket' : '--azureblob-no-check-container';
  for (const name of [...backupFiles, manifestFile]) {
    const path = join(directory, name);
    const size = files[name]?.bytes ?? await fileSize(path, maxManifestBytes);
    const object = `${root}/${name}`;
    await cloudCommand(run, bundle, ['copyto', '--immutable', '--checksum', useExistingBucket, path, object]);
    if (await remoteSize(run, bundle, object, size) !== size) throw Error('Uploaded backup object size does not match.');
  }
  return { provider, snapshot };
}

export async function downloadCloudBackup({ bundle, directory, destination, snapshot, keyFile }, run) {
  const root = `${validateCloudDestination(destination)}/${validateSnapshot(snapshot)}`;
  await remoteType(run, bundle, destination);
  await mkdir(directory, { mode: 0o700 });
  const sealed = join(directory, manifestFile), plain = join(directory, 'cloud-manifest.json');
  await download(run, bundle, `${root}/${manifestFile}`, sealed, maxManifestBytes);
  let manifest;
  try {
    const header = await run(process.execPath, ['server.mjs', 'envelope', 'open', '--input', sealed,
      '--output', plain, '--key-file', keyFile], bundle).then(JSON.parse).catch(() => {
      throw Error('Cloud backup manifest could not be authenticated. Check the snapshot ID and recovery key.');
    });
    await fileSize(plain, maxManifestBytes);
    manifest = JSON.parse(await readFile(plain, 'utf8'));
    if (header?.database !== manifestLabel || header.requiredVersion !== '1' || manifest?.version !== 1
      || manifest.snapshot !== snapshot || !installationIdPattern.test(manifest.installationId)
      || header.serverId !== manifest.installationId
      || !backupFiles.every(name => {
        const file = manifest.files?.[name];
        return Number.isSafeInteger(file?.bytes) && file.bytes > 0 && file.bytes <= maxArchiveBytes && /^[0-9a-f]{64}$/.test(file.sha256);
      })) throw Error('Invalid authenticated cloud backup manifest.');
  } finally {
    await unlink(plain).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  for (const name of backupFiles) {
    const path = join(directory, name), expected = manifest.files[name];
    await download(run, bundle, `${root}/${name}`, path, maxArchiveBytes, expected.bytes);
    if ((await fingerprint(path)).sha256 !== expected.sha256) throw Error('Downloaded archive does not match the authenticated backup pair.');
  }
  return { installationId: manifest.installationId, databaseBackup: join(directory, backupFiles[0]), identityBackup: join(directory, backupFiles[1]) };
}
