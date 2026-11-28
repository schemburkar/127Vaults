import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';

const [engine, mode, endpoint, provider] = process.argv.slice(1);
const modes = ['loopback', 'private-lan', 'tailscale'];
if (!modes.includes(mode) || !['docker', 'podman'].includes(engine)) throw Error('Invalid network migration options.');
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
const originalMode = field('VAULTS_ACCESS_MODE');
if (field('VAULTS_ENDPOINT_ALIASES')) throw Error('This network switch replaces the current endpoint and cannot change a server with additional endpoints.');
if (!privateDir || !isAbsolute(privateDir) || !modes.includes(originalMode) ||
    ![undefined, '12780'].includes(field('VAULTS_PUBLISH_PORT'))) {
  throw Error('This migration requires a recorded server on port 12780.');
}
if (mode === originalMode && (mode !== 'private-lan' || endpoint === field('VAULTS_NETWORK_ADDRESS'))) {
  console.log('The server is already configured for this network.'); process.exit(0);
}
let address = '127.0.0.1';
if (mode === 'private-lan') {
  const local = Object.values(networkInterfaces()).flat().some(entry => entry?.family === 'IPv4' && !entry.internal && entry.address === endpoint);
  if (!local || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(endpoint)) {
    throw Error('Set --endpoint to a private IPv4 address assigned to this server computer.');
  }
  address = endpoint;
  if (field('VAULTS_PUBLISH_ADDRESS') !== address) await checkPublication(address, 12780);
}
if (mode !== 'loopback' && field('VAULTS_LOCAL_ADMIN') !== '1') await checkPublication('127.0.0.1', 12781);
if (mode === 'tailscale' || originalMode === 'tailscale') {
  const identity = await discoverTailscaleIdentity();
  if (mode === 'tailscale') address = identity.address;
  if (originalMode === 'tailscale' && field('VAULTS_NETWORK_ADDRESS') !== identity.address) {
    throw Error('Tailscale identity differs from the configured server.');
  }
  const before = serveStatus();
  const originalRoute = before.TCP?.['12780'];
  if (Object.values(before.AllowFunnel ?? {}).some(Boolean) ||
      (originalRoute && (originalMode !== 'tailscale' || !isPrivateForward(originalRoute)))) {
    throw Error('Tailscale port 12780 is occupied or Funnel is enabled. Resolve that on the host before migrating.');
  }
}
const options = ['--private-dir', privateDir, ...(engine === 'docker' ? ['--docker'] : []),
  ...(provider ? ['--compose-provider', provider] : [])];
const server = (...args) => execFileSync(process.execPath, ['server.mjs', ...args], { env, stdio: 'inherit', timeout: 600000 });
const journal = join(privateDir, 'network-migration');
const live = join(privateDir, 'live');
const prior = join(journal, 'live');
if (!lstatSync(live).isDirectory()) throw Error('The current TLS directory is unavailable.');
const updates = { VAULTS_ACCESS_MODE: mode, VAULTS_ENDPOINT_HOST: address, VAULTS_NETWORK_ADDRESS: address,
  VAULTS_PUBLISH_ADDRESS: mode === 'private-lan' ? address : '127.0.0.1', VAULTS_LOCAL_ADMIN: mode === 'loopback' ? '0' : '1' };
const next = old.split(/\r?\n/).filter(line => !Object.hasOwn(updates, line.split('=', 1)[0])).join('\n') +
  '\n' + Object.entries(updates).map(([key, value]) => `${key}=${value}\n`).join('');
const replaceEnv = content => {
  const staged = '.env.network-migration';
  writeFileSync(staged, content, { flag: 'wx', mode: 0o600 });
  renameSync(staged, '.env');
};
const removeTailnetRoute = () => {
  const current = serveStatus().TCP?.['12780'];
  if (!current) return;
  if (!isPrivateForward(current)) throw Error('The Tailscale route changed during migration.');
  execFileSync(tailscaleProgram(), ['serve', ...route, 'off'], { timeout: 15000, stdio: 'inherit' });
  if (serveStatus().TCP?.['12780']) throw Error('Tailscale did not remove the old route.');
};
mkdirSync(journal, { mode: 0o700 });
let stopped = false, moved = false, changed = false;
try {
  writeFileSync(join(journal, 'original.env'), old, { flag: 'wx', mode: 0o600 });
  stopped = true;
  server('install', 'stop', ...options);
  if (originalMode === 'tailscale') removeTailnetRoute();
  renameSync(live, prior);
  moved = true;
  server('tls', 'renew', address, privateDir, '--local-admin');
  replaceEnv(next);
  changed = true;
  server('install', 'start', ...options);
} catch (error) {
  try {
    if (changed) server('install', 'stop', ...options);
    if (changed && mode === 'tailscale') removeTailnetRoute();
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
console.log(`Vault: https://${address}:12780/\nServer Admin: https://127.0.0.1:${mode === 'loopback' ? 12780 : 12781}/admin/\nDownload a new connection file from Server Admin. In your trusted Desktop profile, choose Change server, import the file, and unlock online. Browsers at the new vault URL need device approval.`);
