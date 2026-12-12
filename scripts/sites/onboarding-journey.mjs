// Cross-surface Linux fixture. Run with admin-directory-smoke --docker --onboarding.
import assert from 'node:assert/strict';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createLocalSites } from './local.mjs';
import { readLocalMail } from './mail.mjs';
import { couponProvider } from './fixtures/coupon-provider.mjs';
import { hashPassword } from '../../apps/server/src/admin/credentials.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const { Client } = createRequire(new URL('../../apps/server/package.json', import.meta.url))('pg');
const run = promisify(execFile);
const root = resolve(import.meta.dirname, '../..');
const password = process.env.VAULTS_JOURNEY_DATABASE_PASSWORD;
const databasePort = Number(process.env.VAULTS_JOURNEY_DATABASE_PORT);
assert.ok(/^[a-f0-9]{64}$/.test(password) && Number.isInteger(databasePort) && databasePort > 1024 && databasePort <= 65535,
  'Use a disposable PostgreSQL instance from admin-directory-smoke.');
const database = { host: '127.0.0.1', port: databasePort, user: 'postgres', database: 'postgres', password };

const directory = await mkdtemp(join(tmpdir(), '127v-onboarding-journey-'));
let local, browser;
const processes = [];
async function port() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const available = socket.address().port;
  socket.close();
  await once(socket, 'close');
  return available;
}
const node = (args, env) => run(process.execPath, args, { cwd: root, env, timeout: 45000 });
const serverEntry = 'apps/server/src/entry.mjs';
const rand = () => randomBytes(32).toString('hex');

async function localInstallation(dbName, name) {
  const dir = join(directory, name); await mkdir(dir, { mode: 0o700 });
  const file = (name, bytes) => writeFile(join(dir, name), bytes, { mode: 0o600, flag: 'wx' });
  const operatorPassword = rand(), portNumber = await port();
  const env = {
    PATH: process.env.PATH, VAULTS_EXPERIMENTAL: '1', PORT: String(portNumber), VAULTS_TLS_PROFILE: 'browser-compatible',
    VAULTS_DATABASE_HOST: database.host, VAULTS_DATABASE_PORT: String(database.port), VAULTS_DATABASE_USER: database.user,
    VAULTS_DATABASE_NAME: dbName, VAULTS_DATABASE_PASSWORD_FILE: join(dir, 'database-password'),
    VAULTS_READINESS_TOKEN_FILE: join(dir, 'readiness-token'), VAULTS_TOKEN_KEY_FILE: join(dir, 'token-key'),
    VAULTS_CHECKPOINT_KEY_FILE: join(dir, 'checkpoint-key'), VAULTS_ADMIN_OPERATORS_FILE: join(dir, 'operators.json'),
    VAULTS_TLS_CERT: join(dir, 'localhost.crt'), VAULTS_TLS_KEY: join(dir, 'localhost.key'),
    VAULTS_TLS_CA: join(dir, 'localhost.crt'), NODE_EXTRA_CA_CERTS: join(dir, 'localhost.crt'),
    VAULTS_OPAQUE_NODE_MODULE: join(root, 'apps/server/wasm-auth/vaults_browser_fixture.cjs'),
    VAULTS_LICENSE_CLOCK_FILE: join(dir, 'license-clock.json'), VAULTS_BOOTSTRAP_OUTPUT: join(dir, 'bootstrap.txt'),
  };
  await Promise.all([
    file('database-password', password), file('readiness-token', rand()),
    file('token-key', randomBytes(32)), file('checkpoint-key', randomBytes(32)),
    file('operators.json', JSON.stringify({ operators: [{ username: 'journey-owner', role: 'owner', ...hashPassword(operatorPassword) }] })),
    run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-noenc', '-days', '1',
      '-subj', '/CN=Disposable loopback fixture', '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', env.VAULTS_TLS_KEY, '-out', env.VAULTS_TLS_CERT], { cwd: dir }),
  ]);
  const { stdout } = await node([serverEntry, 'provision', 'initialize'], env);
  const { installationId } = JSON.parse(stdout);
  const certificate = new X509Certificate(await readFile(env.VAULTS_TLS_CERT));
  const pin = createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  return { dir, env, file, pin, installationId, operatorPassword, origin: 'https://127.0.0.1:' + portNumber };
}

async function provisionDatabases() {
  const client = new Client(database);
  await client.connect();
  try {
    const schemas = await client.query("SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%'");
    const existing = await client.query("SELECT datname FROM pg_database WHERE datname NOT IN ('postgres','template0','template1')");
    const relations = await client.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'");
    assert.equal(schemas.rowCount + existing.rowCount + relations.rowCount, 0, 'Expected a clean fixture cluster.');
    await client.query('CREATE DATABASE journey_first TEMPLATE template0');
    await client.query('CREATE DATABASE journey_replacement TEMPLATE template0');
  } finally { await client.end(); }
}

async function activate(setupLink, installation) {
  const token = new URL(setupLink).hash.split('.').at(-1);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const base = '/api/trials/' + requestId;
  const headers = { Authorization: 'Bearer ' + token, 'X-127Vaults-Installer-Version': '0.1.29' };
  const catalogue = await local.request('customer', base + '/installer', { headers });
  assert.equal(catalogue.status, 200);
  const plan = await catalogue.json();
  assert.equal(plan.installationId, null);
  const sample = plan.artifacts.find(asset => asset.product === 'installer');
  assert.ok(sample, 'Expected the Linux fixture download in the authorized manifest.');
  const download = await local.request('customer', base + '/artifacts/' + sample.id, { headers });
  assert.equal(download.status, 200);
  assert.equal(createHash('sha256').update(Buffer.from(await download.arrayBuffer())).digest('hex'), sample.sha256);
  const activation = await local.request('customer', base + '/activate', {
    method: 'POST', headers: { ...headers, Origin: local.origins.customer, 'Content-Type': 'application/json' },
    body: JSON.stringify({ installationId: installation.installationId }),
  });
  assert.equal(activation.status, 200);
  const [license, keys] = await Promise.all(['license', 'public-keys'].map(path => local.request('customer', base + '/' + path, { headers })));
  assert.equal(license.status, 200); assert.equal(keys.status, 200);
  await Promise.all([installation.file('license.json', await license.text()), installation.file('issuer-keys.json', await keys.text())]);
  installation.env.VAULTS_LICENSE_FILE = join(installation.dir, 'license.json');
  installation.env.VAULTS_LICENSE_PUBLIC_KEYS_FILE = join(installation.dir, 'issuer-keys.json');
  return (await activation.json()).expiresAt;
}

async function startServer(installation) {
  const processHandle = spawn(process.execPath, [serverEntry, 'serve'], { cwd: root, env: installation.env, stdio: 'ignore' });
  processes.push(processHandle);
  for (let attempt = 0; attempt < 40; attempt++) {
    if (processHandle.exitCode !== null) throw Error('Disposable server exited before readiness.');
    try {
      await node(['-e', 'fetch(process.argv[1]).then(response => { if (!response.ok) process.exitCode = 1; })',
        installation.origin + '/health/live'], installation.env);
      return;
    } catch { await delay(250); }
  }
  throw Error('Disposable server did not become ready.');
}

let requestId;
try {
  await provisionDatabases();
  const first = await localInstallation('journey_first', 'first');
  const replacement = await localInstallation('journey_replacement', 'replacement');
  const origins = { public: 'http://localhost:' + await port(), admin: 'http://admin.localhost:' + await port(),
    customer: 'http://manage.localhost:' + await port() };
  const couponEmail = 'coupon-journey@example.invalid';
  const coupon = couponProvider(couponEmail);
  local = await createLocalSites({
    directory: join(directory, 'sites'), origins, sampleInstaller: true, outboundService: coupon.fetch,
    portalBindings: { customer: coupon.bindings, admin: coupon.bindings },
  });
  await local.listen();
  const executablePath = process.env.VAULTS_BROWSER_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--ignore-certificate-errors-spki-list=' + [first.pin, replacement.pin].join(',')] });
  const context = await browser.newContext();
  context.setDefaultTimeout(12000);
  const allowed = [...Object.values(origins), first.origin, replacement.origin];
  await context.route('**/*', route => allowed.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());

  const email = 'onboarding-journey@example.invalid';
  const intake = await local.request('public', '/api/waitlist', { method: 'POST', headers: {
    Origin: origins.public, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ contactName: 'Journey Fixture', email, plan: 'commercial', requestedSeats: 5, organization: 'Fictional Workshop', website: '', consent: true }) });
  assert.equal(intake.status, 202);

  const admin = await context.newPage();
  await admin.goto(origins.admin + '/access-admin');
  await admin.locator('#admin-key').fill(local.operatorToken);
  await admin.getByRole('button', { name: 'Sign in', exact: true }).click();
  const open = admin.getByRole('button', { name: 'Open ' + email });
  await open.click();
  requestId = await open.getAttribute('data-record-key');
  await admin.getByRole('button', { name: 'Approve', exact: true }).click();
  const confirm = admin.locator('dialog[open] #confirm-check');
  await confirm.check();
  await admin.locator('dialog[open] #confirm-submit').click();
  await admin.locator('.request-journey').getByText('Access approved', { exact: false }).waitFor();

  const manage = await context.newPage();
  async function signInCustomer(page, identity) {
    await page.goto(origins.customer + '/portal');
    await page.locator('#email').fill(identity);
    await page.locator('#email-start button[type=submit]').click();
    await page.locator('#email-complete').waitFor({ state: 'visible' });
    const mail = (await readLocalMail(local.directory)).filter(row => row.to === identity).at(-1);
    const code = /code is (\d{6})/.exec(mail?.text || '')?.[1];
    assert.ok(code, 'Expected a local capture code.');
    await page.locator('#code').fill(code);
    await page.locator('#email-complete button[type=submit]').click();
    await page.locator('#portal-account').waitFor({ state: 'visible' });
  }
  await signInCustomer(manage, email);
  await manage.getByRole('link', { name: 'Start server setup' }).click();
  await manage.getByRole('button', { name: 'Generate setup link', exact: true }).click();
  await manage.getByRole('button', { name: 'Copy setup link' }).waitFor();
  const setupLink = await manage.locator('#installer-setup-value').inputValue();
  await admin.reload();
  await admin.getByText('Setup link issued', { exact: true }).waitFor();
  assert.equal(await admin.getByText('License activated', { exact: true }).count(), 0);

  const expiry = await activate(setupLink, first);
  await manage.getByRole('button', { name: 'Refresh license status' }).click();
  await manage.locator('#trial-next').getByText(/license is bound to an installation/).waitFor();
  assert.match(await manage.locator('#trial-status').textContent(), /Bound to /);
  await admin.reload();
  await admin.getByText('License activated', { exact: true }).waitFor();
  await startServer(first);

  const server = await context.newPage();
  async function seeLocal(installation) {
    await server.goto(installation.origin + '/admin/');
    await server.getByLabel('Operator name').fill('journey-owner');
    await server.getByLabel('Password', { exact: true }).fill(installation.operatorPassword);
    await server.getByRole('button', { name: 'Sign in', exact: true }).click();
    await server.getByText(/Active on this server/).waitFor();
    await server.getByText(/use the installer’s one-time code/).waitFor();
  }
  await seeLocal(first);
  await node([serverEntry, 'provision', 'create-bootstrap-token'], first.env);
  await node(['scripts/live-mvp-acceptance.mjs', first.origin, first.env.VAULTS_TLS_CERT, first.env.VAULTS_BOOTSTRAP_OUTPUT, '--owner-only'], first.env);
  await server.getByRole('button', { name: 'Refresh', exact: true }).click();
  await server.getByText(/An active vault owner is enrolled/).waitFor();
  await server.getByText('1 active · 0 reserved · 4 available · 5 seats').waitFor();
  await server.locator('.card').filter({ hasText: 'Active device registrations' }).locator('.value').getByText('1', { exact: true }).waitFor();

  await manage.goto(origins.customer + '/trial?request=' + requestId + '&action=replace');
  await manage.locator('#replacement-retired').check();
  await manage.locator('#replacement-request button').click();
  await manage.getByText(/Previous server binding retired/).waitFor();
  assert.equal(await manage.locator('#installer-setup-value').inputValue(), '');
  const stale = await local.request('customer', '/api/trials/' + requestId + '/installer', {
    headers: { Authorization: 'Bearer ' + new URL(setupLink).hash.split('.').at(-1), 'X-127Vaults-Installer-Version': '0.1.29' },
  });
  assert.equal(stale.status, 401);
  await admin.reload();
  await admin.getByText('Retired · replacement pending', { exact: true }).waitFor();
  // Global retirement does not modify the license files on a disconnected host.
  await server.getByRole('button', { name: 'Refresh', exact: true }).click();
  await server.getByText(/Active on this server/).waitFor();
  await manage.getByRole('button', { name: 'Generate setup link', exact: true }).click();
  await manage.getByRole('button', { name: 'Copy setup link' }).waitFor();
  assert.equal(await activate(await manage.locator('#installer-setup-value').inputValue(), replacement), expiry);
  await startServer(replacement);
  await seeLocal(replacement);
  await admin.reload();
  await admin.getByText('License activated', { exact: true }).waitFor();
  await open.click();
  await admin.locator('.request-journey').getByText(/Replacement license activated/).waitFor();
  // Settle the separate checkout against the in-memory provider and leave it unactivated.
  await manage.locator('body').evaluate(async (_, origin) => {
    const response = await fetch(origin + '/api/customer/logout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    if (!response.ok) throw Error('Could not end the first fixture session.');
  }, origins.customer);
  await signInCustomer(manage, couponEmail);
  const post = (page, path, body) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }, { path, body });
  const order = await post(manage, '/api/billing/personal-order', { acceptTerms: true });
  assert.equal(order.status, 200); assert.match(order.body.requestId, /^[a-f0-9]{64}$/);
  const checkout = await post(manage, '/api/billing/' + order.body.requestId + '/checkout', { coupon: 'JOURNEY' });
  assert.equal(checkout.status, 200);
  const reconciled = await post(admin, '/api/access-admin/billing/' + order.body.requestId + '/reconcile', {});
  assert.equal(reconciled.status, 200);
  assert.equal(reconciled.body.settlement?.state, 'settled_discounted');
  assert.equal(reconciled.body.settlement?.amount, 0);
  assert.equal(reconciled.body.accessReady, true);
  await admin.goto(origins.admin + '/subscriptions');
  await admin.getByLabel('Follow-up', { exact: true }).selectOption('unactivated');
  const unactivated = admin.getByRole('row').filter({ hasText: couponEmail });
  assert.match(await unactivated.textContent(), /active.*No license issued.*No server activated/i);
  assert.equal(await unactivated.getByText('Preview license eligible').count(), 0);
  assert.equal(coupon.used.filter(path => path === '/checkouts').length, 1);
  console.log('Approved request, Manage grant and refresh, Linux owner enrollment, replacement, and never-activated coupon verified.');
} finally {
  await browser?.close();
  for (const processHandle of processes) {
    if (processHandle.exitCode !== null) continue;
    const exit = once(processHandle, 'exit');
    processHandle.kill();
    await exit;
  }
  await local?.close();
  await rm(directory, { recursive: true, force: true });
}
