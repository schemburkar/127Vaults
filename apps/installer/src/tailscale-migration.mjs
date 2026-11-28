import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';

const [engine, mode, endpoint, provider] = process.argv.slice(1);
if (!['loopback', 'private-lan', 'tailscale'].includes(mode) || !['docker', 'podman'].includes(engine)) {
  throw Error('Invalid network options.');
}
const compose = readFileSync('compose.test.yaml', 'utf8');
const deployment = readFileSync('lib/test-install.mjs', 'utf8');
if (!compose.includes('VAULTS_ENDPOINT_ALIASES:') || !deployment.includes('VAULTS_ADDITIONAL_BINDINGS')) {
  throw Error('Upgrade the installed server to a bundle that supports additional network routes before using this command.');
}
const { checkPublication, discoverTailscaleIdentity, inspectTailnetForward, tailscaleProgram } =
  await import(pathToFileURL(join(process.cwd(), 'lib/private-network.mjs')));
const original = readFileSync('.env', 'utf8');
const field = name => new RegExp('^' + name + '=([^\r\n]+)', 'm').exec(original)?.[1];
const privateDir = field('VAULTS_TLS_DIR');
const primary = field('VAULTS_ENDPOINT_HOST');
const primaryMode = field('VAULTS_ACCESS_MODE');
const primaryBind = field('VAULTS_PUBLISH_ADDRESS');
if (!privateDir || !isAbsolute(privateDir) || !primary || !primaryBind ||
    !['loopback', 'private-lan', 'tailscale'].includes(primaryMode) ||
    ![undefined, '12780'].includes(field('VAULTS_PUBLISH_PORT'))) {
  throw Error('An initialized port-12780 vault is required.');
}
const aliases = new Set(field('VAULTS_ENDPOINT_ALIASES')?.split(',') ?? []);
const bindings = new Set(field('VAULTS_ADDITIONAL_BINDINGS')?.split(',') ?? []);
let tailnet = field('VAULTS_ADDITIONAL_TAILNET');
let newTailnet = false;
let address = '127.0.0.1';
if (mode === 'private-lan') {
  const local = Object.values(networkInterfaces()).flat().some(entry =>
    entry?.family === 'IPv4' && !entry.internal && entry.address === endpoint);
  if (!local || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(endpoint)) {
    throw Error('Set --endpoint to a private IPv4 address assigned to this computer.');
  }
  address = endpoint;
  const previousLan = primaryMode === 'private-lan' ? primaryBind : [...bindings].find(bind => bind !== '127.0.0.1');
  if (previousLan && previousLan !== address) throw Error('A different home-network listener already exists.');
}
if (mode === 'tailscale') {
  address = (await discoverTailscaleIdentity()).address;
  const previous = primaryMode === 'tailscale' ? field('VAULTS_NETWORK_ADDRESS') : tailnet;
  if (previous && previous !== address) throw Error('The Tailscale address differs from the recorded route.');
  if (!previous) {
    const status = await inspectTailnetForward(address);
    tailnet = address;
    newTailnet = !status.alreadyConfigured;
  }
}
if (address === primary || aliases.has(address)) {
  console.log('This vault address is already configured.');
  process.exit(0);
}
const bind = mode === 'tailscale' ? '127.0.0.1' : address;
if (bind !== primaryBind && !bindings.has(bind)) {
  await checkPublication(bind, 12780);
  bindings.add(bind);
}
if (field('VAULTS_LOCAL_ADMIN') !== '1') await checkPublication('127.0.0.1', 12781);
aliases.add(address);

const options = ['--private-dir', privateDir, ...(engine === 'docker' ? ['--docker'] : []),
  ...(provider ? ['--compose-provider', provider] : [])];
const server = (args, env = process.env) => execFileSync(process.execPath, ['server.mjs', ...args],
  { env: { ...env, VAULTS_ENGINE: engine }, stdio: 'inherit', timeout: 600000 });
const updates = { VAULTS_ENDPOINT_ALIASES: [...aliases].join(','), VAULTS_ADDITIONAL_BINDINGS: [...bindings].join(','),
  VAULTS_ADDITIONAL_TAILNET: tailnet ?? '', VAULTS_LOCAL_ADMIN: '1' };
const next = original.split(/\r?\n/).filter(line => !Object.hasOwn(updates, line.split('=', 1)[0])).join('\n') +
  '\n' + Object.entries(updates).map(([name, value]) => name + '=' + value + '\n').join('');
const replaceEnv = content => {
  writeFileSync('.env.network-migration', content, { flag: 'wx', mode: 0o600 });
  renameSync('.env.network-migration', '.env');
};
const journal = join(privateDir, 'network-migration');
const live = join(privateDir, 'live');
const prior = join(journal, 'live');
if (!lstatSync(live).isDirectory()) throw Error('The current TLS directory is unavailable.');
mkdirSync(journal, { mode: 0o700 });
let moved = false;
let changed = false;
try {
  writeFileSync(join(journal, 'original.env'), original, { flag: 'wx', mode: 0o600 });
  renameSync(live, prior);
  moved = true;
  server(['tls', 'renew', primary, privateDir, '--local-admin'],
    { ...process.env, VAULTS_ENDPOINT_ALIASES: updates.VAULTS_ENDPOINT_ALIASES });
  replaceEnv(next);
  changed = true;
  server(['install', 'start', ...options]);
} catch (error) {
  try {
    if (changed && newTailnet) {
      const status = await inspectTailnetForward(address);
      if (status.alreadyConfigured) execFileSync(tailscaleProgram(),
        ['serve', '--tcp=12780', 'tcp://127.0.0.1:12780', 'off'], { timeout: 15000, stdio: 'inherit' });
    }
    if (changed) replaceEnv(original);
    if (moved) {
      rmSync(live, { recursive: true, force: true });
      renameSync(prior, live);
    }
    if (changed) server(['install', 'start', ...options]);
    rmSync(journal, { recursive: true });
  } catch {
    throw Error('Network change rollback could not finish. Recovery files are in ' + journal, { cause: error });
  }
  throw Error('Adding vault access failed. The original configuration was restored.', { cause: error });
}
rmSync(journal, { recursive: true });
console.log('Original vault: https://' + primary + ':12780/\nAdditional vault: https://' + address +
  ':12780/\nUse your trusted device at the original URL to approve enrollment at the additional URL.');
