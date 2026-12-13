import {adminVerificationFixture} from '../../apps/public-intake/test/fixtures/admin-verification.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { buildSet, publishSet, nextPatch, coordinatedVersions, retainPreviousMajors } from './set.mjs';
import { verifyRelease } from './verify-release.mjs';
import { verifyEmbeddedAgreements, verifyLiveDelivery } from './verify-set.mjs';
import { checkLocalCatalogue } from '../cloudflare/artifacts.mjs';
import { catalogueIdentity } from '../../apps/public-intake/cloudflare/catalogue.mjs';
import { experimentalMacAssets } from './github.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const revision = 'a'.repeat(40);
const present = path => access(path).then(() => true, () => false);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const save = (path, value) => writeFile(path, JSON.stringify(value));
const macPlatforms = ['macos-x64', 'macos-arm64'];
const platforms = [['extension','chromium'],['desktop','windows'],['desktop','linux'],['cli','windows'],['cli','linux'],['server','linux-amd64']];

async function fixture(t, { baselineVersion, targetVersion = '0.1.3' } = {}) {
  const root = await mkdtemp(join(tmpdir(), '127vaults-release-set-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [], smokeArguments = [];
  const issuer = { trial: generateKeyPairSync('ml-dsa-65').publicKey.export({ type: 'spki', format: 'pem' }) };
  async function release(directory, product, platform, version, issuerKeys = issuer) {
    await mkdir(directory, { recursive: true });
    const extension = { server: 'tar.gz', extension: 'zip', cli: 'zip', desktop: 'exe', installer: 'zip' }[product];
    const name = macPlatforms.includes(platform) ? product === 'desktop'
      ? `127vaults-desktop-${version}-${platform}-experimental.zip`
      : `127vaults-installer-${version}-${platform}.tar.gz`
      : `127vaults-${product}-${version}-${platform}.${extension}`;
    const files = [];
    for (const [file, bytes] of [[name, Buffer.from(name)], ['LICENSE.md', Buffer.from('Source terms\n')], ['COMMERCIAL-LICENSE.md', Buffer.from('Commercial terms\n')]]) {
      await writeFile(join(directory, file), bytes); files.push({ name: file, sizeBytes: bytes.length, sha256: sha(bytes) });
    }
    await writeFile(join(directory, 'SHA256SUMS'), files.map(f => `${f.sha256}  ${f.name}\n`).join(''));
    await save(join(directory, 'release.json'), { schemaVersion: 1, status: 'complete', channel: 'private-test', signed: false,
      product, platform, packageVersion: version, sourceRevision: revision, requestedSourceRevision: revision,
      ...(macPlatforms.includes(platform) ? { experimentalMac: true } : {}),
      inputFingerprint: 'b'.repeat(64), files, ...(product === 'server' ? { issuerPublicKeys: issuerKeys } : {}) });
  }
  async function catalogue({ releaseDirectories }) {
    const artifacts = [];
    let serverIssuer;
    for (const directory of releaseDirectories) {
      const m = await verifyRelease(directory);
      if (m.product === 'server') serverIssuer = m.issuerPublicKeys;
      for (const [index, file] of m.files.entries()) artifacts.push({ id: m.product === 'server' && index === 0 ? 'server' : `${m.product}-${m.platform}-${index}`,
        filename: file.name, label: file.name, path: join(directory, file.name), sourceRevision: revision,
        product: m.product, platform: m.platform, supporting: index > 0, sha256: file.sha256, sizeBytes: file.sizeBytes });
    }
    return { schemaVersion: 1, sourceRevision: revision, issuerPublicKeys: serverIssuer, artifacts };
  }
  const baselineDirectories = [];
  for (const [p, platform] of platforms) {
    const directory = join(root, 'baseline', p, platform); await release(directory, p, platform, baselineVersion || (p === 'extension' ? '0.1.2' : p === 'server' ? '0.0.5' : '0.0.3')); baselineDirectories.push(directory);
  }
  const baseline = await catalogue({ releaseDirectories: baselineDirectories });
  const active = { origin: 'https://vaults.example.com', issuerKeyId: 'trial', catalogueFile: join(root, 'baseline.json'),
    stateDirectory: join(root, 'state'), secretsDirectory: join(root, 'secrets') };
  await save(active.catalogueFile, baseline); await mkdir(active.stateDirectory); await save(join(active.stateDirectory, 'state.json'), { databaseId: 'fixture' });
  await mkdir(active.secretsDirectory); await writeFile(join(active.secretsDirectory, 'r2-upload.json'), JSON.stringify({ R2_ACCESS_KEY_ID: 'fixture-access', R2_SECRET_ACCESS_KEY: 'fixture-secret' }));
  const settings = { cacheRoot: join(root, 'cache'), outputRoot: join(root, 'output'), versions: {},
    macPackages: join(root, 'mac-packages'), ...(baselineVersion ? { version: targetVersion } : {}),
    composeProvider: join(root, 'compose.exe'), sevenZip: join(root, '7z.exe'), port: 12935,
    deploymentConfig: join(root, 'config.json'), pointer: join(root, 'latest.json') };
  await writeFile(settings.composeProvider, ''); await writeFile(settings.sevenZip, ''); await save(settings.deploymentConfig, active);
  for (const product of ['desktop', 'installer']) {
    for (const platform of macPlatforms) await release(join(settings.macPackages, product, targetVersion, platform), product, platform, targetVersion);
  }
  const deps = { hostPlatform: 'win32', git: async (_repo, args) => args[0] === 'rev-parse' ? revision : '',
    createPlan: async () => ({ packageVersion: '0.1.0' }), checkLocalCatalogue, verifyRelease, catalogueIdentity, experimentalMacAssets,
    protectedDirectory: directory => mkdir(directory, { recursive: true }),
    loadSecrets: async () => ({ OPERATOR_TOKEN: 'private-token' }), auditPublication: async () => calls.push('audit'),
    prepareTrialCatalogue: catalogue,
    runRelease: async r => { calls.push(`build:${r.product}/${r.platform}`); await release(join(r.outputRoot, r.product, r.version, r.product === 'server' ? 'linux-amd64' : r.product === 'extension' ? 'chromium' : r.platform), r.product, r.product === 'server' ? 'linux-amd64' : r.product === 'extension' ? 'chromium' : r.platform, r.version, r.issuerPublicKeys ? await json(r.issuerPublicKeys) : issuer); },
    verifyEmbeddedAgreements: async dirs => { assert.equal(dirs.length, 12); calls.push('embedded'); },
    execute: async (command, args) => {
      if (command === 'podman' && args[0] === 'machine') return JSON.stringify([{ ConnectionInfo: { PodmanPipe: { Path: '\\\\.\\pipe\\fixture' } } }]);
      if (args[0]?.endsWith('server-release-smoke.mjs')) {
        calls.push('acceptance'); smokeArguments.push(args); const work = args[args.indexOf('--work') + 1]; await mkdir(work);
        const bytes = await readFile(args[args.indexOf('--bundle') + 1]);
        const fresh = args.includes('--fresh-baseline');
        const names = ['fresh identity and packaged admin setup', 'verified HTTPS startup', 'signed commercial fixture license installed',
          'owner and encrypted-item hostile paths', 'packaged admin sign-in, audited writes, replay and sign-out',
          'current-schema encrypted database and identity backup', 'guarded combined restore into a new empty project',
          'pre-backup owner login and encrypted item read after restore'];
        if (!fresh) names.push('existing encrypted vault and signed license survive guarded compressed-bundle upgrade');
        await save(join(work, 'evidence.json'), { status: 'passed', archiveSha256: sha(bytes),
          upgradeMode: fresh ? 'fresh-baseline' : 'upgrade', checks: names.map(name => ({ name, status: 'passed' })) });
      }
      return '';
    },
    cloudflare: async action => { calls.push(action); },
    verifyLiveDelivery: async () => { calls.push('live'); assert.deepEqual(await json(settings.deploymentConfig), active); return { status: 'passed' }; },
  };
  const request = { action: 'build', label: 'fixture-set', ref: revision };
  return { root, calls, settings, active, deps, request, smokeArguments };
}

test('set preview coordinates versions without creating outputs or publishing', async t => {
  const f = await fixture(t); const p = await buildSet({ ...f.request, plan: true }, f.settings, f.active, f.deps);
  assert.deepEqual(new Set(Object.values(p.versions)), new Set(['0.1.3']));
  assert.equal(p.releaseDirectories.length, 12); assert.ok(p.releaseDirectories.every(dir => dir.includes(join('0.1.3', '')))); assert.equal(await present(p.directory), false); assert.deepEqual(f.calls, []);
  assert.throws(() => nextPatch('0.1.2.3'), /explicit/);
});

test('failed build leaves no ready pointer and resume preserves completed packages', async t => {
  const f = await fixture(t), build = f.deps.runRelease;
  f.deps.runRelease = async r => { if (r.product === 'cli') throw Error('compiler failed'); return build(r); };
  await assert.rejects(buildSet(f.request, f.settings, f.active, f.deps), /compiler failed/);
  assert.equal(await present(f.settings.pointer), false); const before = f.calls.filter(x => x.startsWith('build:')).length;
  f.deps.runRelease = build;
  const record = await buildSet(f.request, f.settings, f.active, f.deps);
  assert.equal(record.status, 'tested'); assert.equal(f.calls.filter(x => x.startsWith('build:')).length - before, 5);
  assert.equal(f.calls.includes('upload'), false); assert.ok(f.calls.indexOf('embedded') < f.calls.indexOf('acceptance'));
});

test('Mac packages join the protected catalogue and missing or mismatched packages stop before builds', async t => {
  const f = await fixture(t);
  await assert.rejects(buildSet(f.request, { ...f.settings, macPackages: null }, f.active, f.deps), /Supply verified Intel and Apple Silicon Mac/);
  assert.deepEqual(f.calls, []);
  const manifest = join(f.settings.macPackages, 'desktop/0.1.3/macos-x64/release.json');
  const original = await json(manifest);
  await save(manifest, { ...original, sourceRevision: 'b'.repeat(40) });
  await assert.rejects(buildSet(f.request, f.settings, f.active, f.deps), /version\/source/);
  assert.deepEqual(f.calls, []);
  await save(manifest, original);
  const record = await buildSet(f.request, f.settings, f.active, f.deps);
  const catalogue = await json(record.catalogueFile);
  for (const product of ['desktop', 'installer']) {
    for (const platform of macPlatforms) assert.ok(catalogue.artifacts.some(asset => asset.product === product && asset.platform === platform && !asset.supporting));
  }
  assert.ok(!f.calls.some(call => macPlatforms.some(platform => call.endsWith('/' + platform))));
});

test('workstation packages before the ARM handoff and seal requires both Mac architectures', async t => {
  const f = await fixture(t);
  const stage = part => ({ ...f.request, action: 'package', packagePart: part });
  for (const part of ['extension', 'desktop', 'cli', 'server', 'installer']) {
    await buildSet(stage(part), { ...f.settings, macPackages: null }, f.active, f.deps);
  }
  const beforeSeal = f.calls.filter(call => call.startsWith('build:')).length;
  assert.equal(beforeSeal, 8);
  const manifest = join(f.settings.macPackages, 'installer/0.1.3/macos-arm64/release.json');
  const original = await json(manifest);
  await save(manifest, { ...original, sourceRevision: 'b'.repeat(40) });
  await assert.rejects(buildSet(stage('seal'), f.settings, f.active, f.deps), /version\/source/);
  await save(manifest, original);
  await buildSet(stage('seal'), f.settings, f.active, f.deps);
  assert.equal(f.calls.filter(call => call.startsWith('build:')).length, beforeSeal);
  assert.equal((await buildSet({ ...f.request, action: 'accept' }, f.settings, f.active, f.deps)).status, 'tested');
});

test('embedded Mac app agreements are read from the signed app resources', async t => {
  const f = await fixture(t), directory = join(f.settings.macPackages, 'desktop/0.1.3/macos-x64');
  const members = [];
  await verifyEmbeddedAgreements([directory], {}, async (_program, args) => {
    members.push(args[2]);
    return args[2].endsWith('/COMMERCIAL-LICENSE.md') ? 'Commercial terms' : 'Source terms';
  });
  assert.deepEqual(members, ['127Vaults Desktop.app/Contents/Resources/LICENSE.md', '127Vaults Desktop.app/Contents/Resources/COMMERCIAL-LICENSE.md']);
});

test('publish activates once after verification and updates local default only after live checks', async t => {
  const f = await fixture(t); await buildSet(f.request, f.settings, f.active, f.deps); f.calls.length = 0;
  await publishSet({}, f.settings, f.active, f.deps);
  assert.deepEqual(f.calls, ['audit', 'backup', 'dry-run', 'provision', 'upload', 'deploy', 'live']);
  assert.equal((await json(f.settings.deploymentConfig)).releaseId, 'fixture-set');
  assert.equal((await json(join(f.settings.cacheRoot, 'sets/fixture-set/published.json'))).status, 'passed');
});

test('failed upload never deploys or changes active configuration', async t => {
  const f = await fixture(t); await buildSet(f.request, f.settings, f.active, f.deps); f.calls.length = 0;
  f.deps.cloudflare = async action => { f.calls.push(action); if (action === 'upload') throw Error('upload failed'); };
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /upload failed/);
  assert.equal(f.calls.includes('deploy'), false); assert.deepEqual(await json(f.settings.deploymentConfig), f.active);
});

test('website edits during upload stop activation', async t => {
  const f = await fixture(t); await buildSet(f.request, f.settings, f.active, f.deps); f.calls.length = 0;
  let changed = false;
  f.deps.git = async (_repo, args) => { if (args[0] === 'diff' && changed) throw Error('Sources changed during upload'); return revision; };
  f.deps.cloudflare = async action => { f.calls.push(action); if (action === 'upload') changed = true; };
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /during upload/);
  assert.equal(f.calls.includes('deploy'), false); assert.deepEqual(await json(f.settings.deploymentConfig), f.active);
});

test('tampered installer or unrelated acceptance evidence blocks all remote operations', async t => {
  const f = await fixture(t), record = await buildSet(f.request, f.settings, f.active, f.deps); f.calls.length = 0;
  const proof = await json(record.acceptanceFile); await save(record.acceptanceFile, { ...proof, archiveSha256: '0'.repeat(64) });
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /evidence/); assert.deepEqual(f.calls, []);
  await save(record.acceptanceFile, proof);
  const cat = await json(record.catalogueFile); await writeFile(cat.artifacts[0].path, 'tampered');
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /checksum/); assert.deepEqual(f.calls, []);
});

test('publish preview runs no remote commands and failed live check preserves previous default', async t => {
  const f = await fixture(t); await buildSet(f.request, f.settings, f.active, f.deps); f.calls.length = 0;
  await publishSet({ plan: true }, f.settings, f.active, f.deps); assert.deepEqual(f.calls, []);
  f.deps.verifyLiveDelivery = async () => { throw Error('delivery mismatch'); };
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /delivery mismatch/);
  assert.deepEqual(await json(f.settings.deploymentConfig), f.active);
  assert.equal(await present(join(f.settings.cacheRoot, 'sets/fixture-set/published.json')), false);
});

test('verification-only resumes a deployed set without uploading or deploying again', async t => {
  const f = await fixture(t);
  await buildSet(f.request, f.settings, f.active, f.deps);
  const verify = f.deps.verifyLiveDelivery;
  f.deps.verifyLiveDelivery = async () => { throw Error('temporary network failure'); };
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /temporary network/);
  f.calls.length = 0;
  f.deps.verifyLiveDelivery = verify;
  await publishSet({ action: 'verify' }, f.settings, f.active, f.deps);
  assert.ok(!f.calls.some(call => ['backup', 'dry-run', 'provision', 'upload', 'deploy'].includes(call)));
  assert.equal((await json(join(f.settings.cacheRoot, 'sets/fixture-set/published.json'))).status, 'passed');
});

test('staged acceptance retries a failed smoke without packaging again', async t => {
  const f = await fixture(t);
  const set = join(f.settings.cacheRoot, 'sets/fixture-set');
  const packagePart = part => buildSet({ ...f.request, action: 'package', packagePart: part }, f.settings, f.active, f.deps);
  for (const part of ['extension', 'desktop', 'cli', 'server', 'installer']) await packagePart(part);
  assert.equal(f.calls.filter(call => call.startsWith('build:')).length, 8);
  assert.equal(await present(join(set, 'packaged.json')), false);
  await packagePart('seal');
  assert.equal(f.calls.filter(call => call.startsWith('build:')).length, 8);
  assert.equal((await json(join(set, 'packaged.json'))).status, 'packaged');
  assert.equal(await present(join(set, 'build.json')), false);
  assert.equal(f.calls.includes('acceptance'), false);
  f.calls.length = 0;
  await assert.rejects(publishSet({ label: f.request.label, action: 'deploy' }, f.settings, f.active, f.deps), /build.json/);
  const execute = f.deps.execute;
  f.deps.execute = async (command, args, options) => {
    if (args[0]?.endsWith('server-release-smoke.mjs')) throw Error('fixture startup failed');
    return execute(command, args, options);
  };
  const accept = () => buildSet({ ...f.request, action: 'accept' }, { ...f.settings, macPackages: null }, f.active, f.deps);
  await assert.rejects(accept(), /fixture startup failed/);
  assert.equal(await present(join(set, 'build.json')), false);
  f.deps.execute = execute;
  const catalogue = await json(join(set, 'catalogue.json'));
  const { path } = catalogue.artifacts[0];
  const original = await readFile(path);
  await writeFile(path, Buffer.from('modified installer archive'));
  await assert.rejects(accept(), /checksum/);
  await writeFile(path, original);
  assert.equal((await accept()).status, 'tested');
  assert.deepEqual(f.calls, ['acceptance']);
});

test('staged deployment is checkpointed and retries verify without redeploying', async t => {
  const f = await fixture(t);
  const built = await buildSet(f.request, f.settings, f.active, f.deps);
  const directory = join(f.settings.cacheRoot, 'sets/fixture-set');
  f.calls.length = 0;
  f.deps.cloudflare = async (action, config) => {
    f.calls.push(action);
    if (action === 'deploy') await save(join(config.stateDirectory, 'state.json'), { deployedReleaseIdentity: built.catalogueIdentity });
  };
  const deploy = () => publishSet({ action: 'deploy', label: f.request.label }, f.settings, f.active, f.deps);
  const verify = () => publishSet({ action: 'verify-deployment', label: f.request.label }, f.settings, f.active, f.deps);
  await deploy();
  assert.deepEqual(f.calls, ['audit', 'backup', 'dry-run', 'provision', 'upload', 'deploy']);
  assert.deepEqual(await json(f.settings.deploymentConfig), f.active);
  await deploy();
  const state = join(directory, 'cloudflare/state.json');
  await save(state, { deployedReleaseIdentity: 'a-different-identity' });
  await assert.rejects(verify(), /no matching Cloudflare deployment receipt/);
  await save(state, { deployedReleaseIdentity: built.catalogueIdentity });
  await verify();
  assert.deepEqual(f.calls, ['audit', 'backup', 'dry-run', 'provision', 'upload', 'deploy', 'live']);
  assert.equal((await json(f.settings.deploymentConfig)).releaseId, f.request.label);
});

test('embedded license checker rejects an installer containing different terms', async t => {
  const f = await fixture(t); const dir = dirname((await json(f.active.catalogueFile)).artifacts.find(a => a.product === 'desktop').path);
  await assert.rejects(verifyEmbeddedAgreements([dir], { sevenZip: 'fixture' }, async () => 'different terms'), /Embedded agreement differs/);
});

test('website changes and incomplete platform sets block publication before remote commands', async t => {
  const f = await fixture(t), record = await buildSet(f.request, f.settings, f.active, f.deps); f.calls.length = 0;
  const git = f.deps.git;
  f.deps.git = async (_repo, args) => { if (args[0] === 'diff') throw Error('Website changed'); return revision; };
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /Website changed/); assert.deepEqual(f.calls, []);
  f.deps.git = git;
  await save(join(f.settings.cacheRoot, 'sets/fixture-set/build.json'), { ...record, releaseDirectories: record.releaseDirectories.slice(1) });
  await assert.rejects(publishSet({}, f.settings, f.active, f.deps), /complete Windows\/Linux/); assert.deepEqual(f.calls, []);
});

test('release catalogues preserve older-major download routes across updates', () => {
  const major = version => ({ artifacts: [{ id: 'server', filename: `127vaults-server-${version}.0.0-linux.tar.gz` }] });
  const old = { ...major(1), previousMajors: [{ majorVersion: 0, objectKey: 'releases/zero/catalogue.json', sha256: 'a'.repeat(64) }] };
  assert.deepEqual(retainPreviousMajors(major(1), old, {}).previousMajors, old.previousMajors);
  const next = retainPreviousMajors(major(2), old, { catalogueKey: 'releases/one/catalogue.json', catalogueSha256: 'b'.repeat(64) });
  assert.deepEqual(next.previousMajors.map(v => v.majorVersion), [0, 1]);
  assert.throws(() => retainPreviousMajors(major(2), old, {}), /Previous major/);
});

test('live verification hashes all download ranges and refuses public access or altered bytes', async t => {
  const root=await mkdtemp(join(tmpdir(),'127v-live-operator-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const config={origin:'https://vaults.example.com',secretsDirectory:root},privateToken='private-token'+randomBytes(32).toString('base64url');
  const bytes = Buffer.from('complete-server-download'), asset = { id: 'server', sha256: sha(bytes), sizeBytes: bytes.length, supporting: false };
  const catalogue = { sourceRevision: revision, artifacts: [asset] }; let corrupt = false, publicAccess = false, rateLimited = false;
  const serve = async (url, options = {}) => {
    assert.ok(!url.includes('private-token'));
    if (url.endsWith('/releases')) return Response.json(catalogue);
    if (!options.headers?.Cookie) return new Response(null, { status: publicAccess ? 200 : rateLimited ? 429 : 401 });
    if (options.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(bytes.length) } });
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(options.headers.Range);
    const body = Buffer.from(bytes.subarray(Number(start), Number(end) + 1)); if (corrupt) body[0] ^= 1;
    return new Response(body, { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` } });
  };
  const fetchImpl=await adminVerificationFixture(t,config,privateToken,serve);
  const verify = () => verifyLiveDelivery(config, catalogue, privateToken, { fetchImpl, partSize: 5 });
  assert.equal((await verify()).status, 'passed'); corrupt = true; await assert.rejects(verify(), /checksum/);
  corrupt = false; publicAccess = true; await assert.rejects(verify(), /unauthenticated/);
  publicAccess = false;
  rateLimited = true;
  assert.deepEqual((await verify()).unauthenticatedDenialStatuses, [429]);
  let transient = true;
  assert.equal((await verifyLiveDelivery(config, catalogue, privateToken, {
    partSize: 5,
    fetchImpl: async (...args) => {
      if (transient) { transient = false; throw new TypeError('fetch failed'); }
      return fetchImpl(...args);
    },
  })).status, 'passed');
  let attempts = 0;
  await assert.rejects(verifyLiveDelivery(config, catalogue, privateToken, {
    fetchImpl: async () => { attempts++; throw new TypeError('persistent fetch failure'); },
  }), /persistent fetch failure/);
  assert.equal(attempts, 3);
});

test('coordinated releases advance every component and reject reuse or mixed overrides', () => {
  const current = { server: '0.0.6', desktop: '0.0.5', cli: '0.0.4', extension: '0.1.3', installer: '0.1.0' };
  assert.deepEqual(new Set(Object.values(coordinatedVersions(current))), new Set(['0.1.4']));
  assert.deepEqual(new Set(Object.values(coordinatedVersions(current, {}, '0.2.0'))), new Set(['0.2.0']));
  assert.throws(() => coordinatedVersions(current, { server: '0.2.0', desktop: '0.2.1' }), /one coordinated/);
  for (const version of ['0.0.7', '0.1.3', 'bad']) assert.throws(() => coordinatedVersions(current, {}, version));
});

test('explicit ML-DSA issuer replacement binds packages and secrets, with legacy fixture compatibility scoped to acceptance', async t => {
  const f = await fixture(t);
  const replacement = {trial:generateKeyPairSync('ml-dsa-65').publicKey.export({type:'spki',format:'pem'})};
  f.settings.issuerPublicKeys = join(f.root,'replacement.json'); await save(f.settings.issuerPublicKeys,replacement);
  f.settings.acceptanceIssuerPrivateKey = join(f.root,'old-fixture.pem');
  f.settings.acceptanceAllowClassicalIssuer = true;
  let loaded = false, accepted = false;
  f.deps.loadSecrets = async (active,catalogue) => { assert.deepEqual(catalogue.issuerPublicKeys,replacement); assert.notEqual(active.allowClassicalIssuer,true); loaded = true; };
  const execute = f.deps.execute;
  f.deps.execute = async (command,args,options) => {
    if(args[0]?.endsWith('server-release-smoke.mjs')) {
      assert.equal(args[args.indexOf('--issuer-private-key')+1],f.settings.acceptanceIssuerPrivateKey);
      assert.equal(args[args.indexOf('--allow-classical-issuer')+1],'true'); accepted = true;
    }
    return execute(command,args,options);
  };
  const record = await buildSet(f.request,f.settings,f.active,f.deps);
  assert.ok(loaded && accepted);
  assert.deepEqual((await json(record.catalogueFile)).issuerPublicKeys,replacement);
  assert.notDeepEqual((await json(f.active.catalogueFile)).issuerPublicKeys,replacement);
  // A changed replacement cannot reuse the same request or stale server outputs.
  await save(f.settings.issuerPublicKeys,{trial:generateKeyPairSync('ml-dsa-65').publicKey.export({type:'spki',format:'pem'})});
  await assert.rejects(buildSet(f.request,f.settings,f.active,f.deps),/another release request/);
});

test('replacement issuer input rejects classical keys, oversized files and a classical deployment policy before building', async t => {
  const f=await fixture(t); f.settings.issuerPublicKeys=join(f.root,'replacement.json');
  await save(f.settings.issuerPublicKeys,{trial:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})});
  await assert.rejects(buildSet({...f.request,plan:true},f.settings,f.active,f.deps),/compatibility is disabled/);
  await writeFile(f.settings.issuerPublicKeys,' '.repeat(32769));
  await assert.rejects(buildSet({...f.request,plan:true},f.settings,f.active,f.deps),/Invalid replacement/);
  await save(f.settings.issuerPublicKeys,{trial:generateKeyPairSync('ml-dsa-65').publicKey.export({type:'spki',format:'pem'})});
  await assert.rejects(buildSet({...f.request,plan:true},f.settings,{...f.active,allowClassicalIssuer:true},f.deps),/Disable classical/);
  assert.deepEqual(f.calls,[]);
});

test('a retained old fixture override is ignored after the new issuer becomes the baseline', async t => {
 const f=await fixture(t),baseline=await json(f.active.catalogueFile);
 f.settings.issuerPublicKeys=join(f.root,'same-pins.json');await save(f.settings.issuerPublicKeys,baseline.issuerPublicKeys);
 f.settings.acceptanceIssuerPrivateKey=join(f.root,'old.pem');f.settings.acceptanceAllowClassicalIssuer=true;
 const execute=f.deps.execute;let checked=false;
 f.deps.execute=async(command,args,options)=>{
  if(args[0]?.endsWith('server-release-smoke.mjs')){
   assert.equal(args[args.indexOf('--issuer-private-key')+1],join(f.active.secretsDirectory,'issuer.pem'));
   assert.equal(args.includes('--allow-classical-issuer'),false);checked=true;
  }
  return execute(command,args,options);
 };
 await buildSet(f.request,f.settings,f.active,f.deps);assert.ok(checked);
});

test('v0.1.28 requires exact fresh baseline evidence, never opens the preview as an upgrade source, and publishes in the fixture without a review receipt',async t=>{
  const f=await fixture(t,{baselineVersion:'0.1.27',targetVersion:'0.1.28'});
  const build=await buildSet(f.request,f.settings,f.active,f.deps);
  const [args]=f.smokeArguments;
  assert(args.includes('--fresh-baseline')); assert(!args.includes('--upgrade-from'));
  const evidence=await json(build.acceptanceFile);
  assert.equal(evidence.checks.length,8);
  await save(build.acceptanceFile,{...evidence,checks:evidence.checks.slice(0,-1)});
  await assert.rejects(publishSet({},f.settings,f.active,f.deps),/Server release evidence is incomplete/);
  await save(build.acceptanceFile,evidence);
  assert(!f.calls.includes('deploy'));
  await publishSet({},f.settings,f.active,f.deps);
  assert(f.calls.includes('deploy'));
  assert.equal(await present(join(f.settings.cacheRoot, 'sets/fixture-set/authentication-review.json')), false);
});

test('v0.1.29 uses v0.1.28 as the required upgrade input and rejects fresh-only evidence',async t=>{
  const f=await fixture(t,{baselineVersion:'0.1.28',targetVersion:'0.1.29'});
  const build=await buildSet(f.request,f.settings,f.active,f.deps);
  const [args]=f.smokeArguments;
  assert.match(args[args.indexOf('--upgrade-from')+1],/127vaults-server-0\.1\.28-/);
  assert(!args.includes('--fresh-baseline'));
  await save(build.acceptanceFile,{...await json(build.acceptanceFile),upgradeMode:'fresh-baseline'});
  await assert.rejects(publishSet({},f.settings,f.active,f.deps),/Server release evidence is incomplete/);
});
