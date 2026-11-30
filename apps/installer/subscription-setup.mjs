// Compatibility with verified bundles whose subscription command was unreachable.
// Reuse their reviewed file writer without editing the bundle or its manifest.
import { readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

async function boundedRead(path, maximum) {
  if ((await stat(path)).size > maximum) throw Error('Subscription setup input is too large.');
  const value = await readFile(path, 'utf8');
  if (Buffer.byteLength(value) > maximum) throw Error('Subscription setup input is too large.');
  return value;
}

export async function configureSubscriptionForInstaller(directory, settings) {
  const root = resolve(directory);
  const manifest = JSON.parse(await boundedRead(join(root, 'manifest.json'), 262144));
  if (!manifest.files?.['lib/license-files.mjs']) throw Error('Bundle does not contain a verified subscription helper. Obtain an updated server bundle.');
  await promisify(execFile)(process.execPath, [join(root, 'install.mjs'), 'verify'], { cwd: root, windowsHide: true, maxBuffer: 65536 });
  const config = await boundedRead(join(root, '.env'), 65536);
  const privateDir = /^VAULTS_TLS_DIR=([^\r\n]+)\r?$/m.exec(config)?.[1];
  if (!privateDir || !isAbsolute(privateDir)) throw Error('Existing private identity directory is missing.');
  const rel = relative(root, resolve(privateDir));
  if (!rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'))) throw Error('Private identity directory must be outside the bundle.');
  const source = await boundedRead(settings, 4096);
  const { configureSubscription } = await import(pathToFileURL(join(root, 'lib/license-files.mjs')));
  await configureSubscription({ runtimeDir: join(privateDir, 'runtime'), envPath: join(root, '.env'), source });
  console.log('Automatic licence updates configured. This step does not start a subscription or change your billing.');
}

if (process.argv[1] === '--installer-subscription') {
  try { await configureSubscriptionForInstaller(process.argv[2], process.argv[3]); }
  catch (error) { console.error(`Subscription setup: ${error.message}`); process.exitCode = 1; }
}
