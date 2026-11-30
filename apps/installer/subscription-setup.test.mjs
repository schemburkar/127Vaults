import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const driver = await readFile(new URL('./subscription-setup.mjs', import.meta.url), 'utf8');
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "127v-renewal ' $ space-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = join(root, 'bundle'), privateDir = join(root, 'private'), settings = join(root, 'settings.json');
  await mkdir(join(bundle, 'lib'), { recursive: true });
  await mkdir(join(privateDir, 'runtime'), { recursive: true });
  await copyFile(new URL('../../deploy/install.mjs', import.meta.url), join(bundle, 'install.mjs'));
  await copyFile(new URL('../../deploy/license-files.mjs', import.meta.url), join(bundle, 'lib/license-files.mjs'));
  const files = {};
  for (const name of ['server-image.tar', 'postgres-image.tar', 'openssl-image.tar', 'server.mjs', 'lib/test-install.mjs', 'compose.test.yaml', 'install.ps1', 'install.sh']) {
    await writeFile(join(bundle, name), 'isolated fixture; not executable');
  }
  for (const name of ['server-image.tar', 'postgres-image.tar', 'openssl-image.tar', 'server.mjs', 'lib/test-install.mjs', 'compose.test.yaml', 'install.mjs', 'install.ps1', 'install.sh', 'lib/license-files.mjs']) {
    files[name] = createHash('sha256').update(await readFile(join(bundle, name))).digest('hex');
  }
  await writeFile(join(bundle, 'manifest.json'), JSON.stringify({ format: 1, files }));
  const env = `VAULTS_TLS_DIR=${privateDir.replaceAll('\\', '/')}\r\n`;
  await writeFile(join(bundle, '.env'), env);
  const input = { refreshToken: randomBytes(32).toString('base64url'), refreshUrl: 'https://manage.example.com/api/billing/' + randomBytes(32).toString('hex') + '/refresh' };
  await writeFile(settings, JSON.stringify(input), { mode: 0o600 });
  const invoke = () => run(process.execPath, ['--input-type=module', '--eval', driver, '--', '--installer-subscription', bundle, settings], { windowsHide: true });
  return { bundle, privateDir, settings, input, env, invoke };
}

test('installer configures and resumes renewal through a verified old bundle without changing its files', async t => {
  const f = await fixture(t), manifest = await readFile(join(f.bundle, 'manifest.json'));
  assert.match((await f.invoke()).stdout, /Automatic licence updates configured/);
  assert.deepEqual(JSON.parse(await readFile(join(f.privateDir, 'runtime/subscription.json'), 'utf8')), f.input);
  const next = { ...f.input, refreshToken: randomBytes(32).toString('base64url') };
  await writeFile(f.settings, JSON.stringify(next));
  await f.invoke();
  assert.deepEqual(JSON.parse(await readFile(join(f.privateDir, 'runtime/subscription.json'), 'utf8')), next);
  const env = await readFile(join(f.bundle, '.env'), 'utf8');
  assert.equal(env.split('VAULTS_SUBSCRIPTION_FILE=').length, 2);
  assert.deepEqual(await readFile(join(f.bundle, 'manifest.json')), manifest);
  if (process.platform !== 'win32') assert.equal((await stat(join(f.privateDir, 'runtime/subscription.json'))).mode & 0o777, 0o600);
});

test('renewal refuses modified bundle code, oversized settings and invalid tokens without changing configuration', async t => {
  const f = await fixture(t);
  for (const input of [{ ...f.input, refreshToken: 'invalid' }, { ...f.input, refreshUrl: 'http://manage.example.com/' }, { value: 'x'.repeat(4096) }]) {
    await writeFile(f.settings, JSON.stringify(input));
    await assert.rejects(f.invoke());
    assert.equal(await readFile(join(f.bundle, '.env'), 'utf8'), f.env);
  }
  await writeFile(f.settings, JSON.stringify(f.input));
  await writeFile(join(f.bundle, 'lib/license-files.mjs'), 'throw Error("must never execute")');
  await assert.rejects(f.invoke(), error => /Bundle checksum mismatch/.test(error.stderr));
  assert.equal(await readFile(join(f.bundle, '.env'), 'utf8'), f.env);
});

test('server subscription command reaches its setup preflight rather than rejecting the supported action', async t => {
  const root = await mkdtemp(join(tmpdir(), '127v-subscription-dispatch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = new URL('../../deploy/test-install.mjs', import.meta.url).href;
  await assert.rejects(run(process.execPath, ['--input-type=module', '--eval',
    'const {runTestInstall}=await import(process.argv[1]);await runTestInstall(["subscription"]);', source], { cwd: root, windowsHide: true }),
    error => /Run init first/.test(error.stderr));
});
