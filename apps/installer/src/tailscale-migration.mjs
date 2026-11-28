import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [engine, provider] = process.argv.slice(1);
const { checkPublication, discoverTailscaleIdentity, tailscaleProgram } =
  await import(pathToFileURL(join(process.cwd(), 'lib/private-network.mjs')));
const env = { ...process.env, VAULTS_ENGINE: engine };
const route = ['--tcp=12780', 'tcp://127.0.0.1:12780'];
const serveStatus = () => JSON.parse(execFileSync(tailscaleProgram(), ['serve', 'status', '--json'],
  { encoding: 'utf8', timeout: 10000, maxBuffer: 1048576 }));
const isPrivateForward = value => value?.TCPForward === '127.0.0.1:12780' && !value.TerminateTLS && !value.HTTPS;
const old = readFileSync('.env', 'utf8');
const field = name => new RegExp(`^${name}=([^\r\n]+)\r?$`, 'm').exec(old)?.[1];
const privateDir = field('VAULTS_TLS_DIR');
if (!privateDir || !isAbsolute(privateDir) || field('VAULTS_ACCESS_MODE') !== 'loopback' ||
    field('VAULTS_PUBLISH_ADDRESS') !== '127.0.0.1' || !['127.0.0.1', 'localhost'].includes(field('VAULTS_ENDPOINT_HOST')) ||
    ![undefined, '12780'].includes(field('VAULTS_PUBLISH_PORT'))) {
  throw Error('This migration supports a recorded loopback server on port 12780.');
}
const { address } = await discoverTailscaleIdentity();
await checkPublication('127.0.0.1', 12781);
const before = serveStatus();
const originalRoute = before.TCP?.['12780'];
if (Object.values(before.AllowFunnel ?? {}).some(Boolean) || (originalRoute && !isPrivateForward(originalRoute))) {
  throw Error('Tailscale port 12780 is occupied or Funnel is enabled. Resolve that on the host before migrating.');
}
const options = ['--private-dir', privateDir, ...(engine === 'docker' ? ['--docker'] : []),
  ...(provider ? ['--compose-provider', provider] : [])];
const server = (...args) => execFileSync(process.execPath, ['server.mjs', ...args], { env, stdio: 'inherit', timeout: 600000 });
const journal = join(privateDir, 'network-migration');
const live = join(privateDir, 'live');
const prior = join(journal, 'live');
if (!lstatSync(live).isDirectory()) throw Error('The current TLS directory is unavailable.');
const updates = { VAULTS_ACCESS_MODE: 'tailscale', VAULTS_ENDPOINT_HOST: address, VAULTS_NETWORK_ADDRESS: address,
  VAULTS_PUBLISH_ADDRESS: '127.0.0.1', VAULTS_LOCAL_ADMIN: '1' };
const next = old.split(/\r?\n/).filter(line => !Object.hasOwn(updates, line.split('=', 1)[0])).join('\n') +
  '\n' + Object.entries(updates).map(([key, value]) => `${key}=${value}\n`).join('');
const replaceEnv = content => {
  const staged = '.env.network-migration';
  writeFileSync(staged, content, { flag: 'wx', mode: 0o600 });
  renameSync(staged, '.env');
};
mkdirSync(journal, { mode: 0o700 });
let stopped = false, moved = false, changed = false;
try {
  writeFileSync(join(journal, 'original.env'), old, { flag: 'wx', mode: 0o600 });
  stopped = true;
  server('install', 'stop', ...options);
  renameSync(live, prior);
  moved = true;
  server('tls', 'renew', address, privateDir, '--local-admin');
  replaceEnv(next);
  changed = true;
  server('install', 'start', ...options);
} catch (error) {
  try {
    if (changed) server('install', 'stop', ...options);
    if (changed && !originalRoute && isPrivateForward(serveStatus().TCP?.['12780'])) {
      execFileSync(tailscaleProgram(), ['serve', ...route, 'off'], { timeout: 15000, stdio: 'inherit' });
    }
    if (changed) replaceEnv(old);
    if (moved) {
      rmSync(live, { recursive: true, force: true });
      renameSync(prior, live);
    }
    if (stopped) server('install', 'start', ...options);
    rmSync(journal, { recursive: true });
  } catch {
    throw Error(`Network change failed and automatic rollback could not finish. Recovery files are in ${journal}.`, { cause: error });
  }
  throw Error('Network change failed. The original server configuration was restored.', { cause: error });
}
rmSync(journal, { recursive: true });
console.log(`Vault: https://${address}:12780/\nServer Admin: https://127.0.0.1:12781/admin/\nDownload a new connection file from Server Admin.`);
