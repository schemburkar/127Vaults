import { provisionAdminDevice } from "../ops/admin-session.mjs";
import {protectFixtureSession} from './fixtures/pqc-device.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createLocalSites } from './local.mjs';
import { readLocalMail } from './mail.mjs';
import { encryptionKey, unseal, seal, limiterKey, limitIdentity } from '../../apps/public-intake/cloudflare/crypto.mjs';
import { generateKeyPairSync, createHash, randomBytes, randomUUID, sign } from 'node:crypto';
import {verifyLicenseFile,verifyLicenseValidationFile} from '../../apps/server/src/license-status.mjs';
import { isoCBOR } from '@simplewebauthn/server/helpers';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), '127v-portal-')); let local;
  t.after(async () => { await local?.close(); await rm(directory, { recursive: true, force: true }); });
  local = await createLocalSites({ directory });
  // Enroll only the disposable local operator, using the same gate as a real session.
  await provisionAdminDevice({ origin: local.origins.admin, secretsDirectory: directory }, local.operatorToken, 'enroll', {
    fetchImpl: (url, options) => local.request('admin', new URL(url).pathname, options),
  });
  const post = (surface, path, body, headers = {}) => local.testRequest(surface, path, { method: 'POST',
    headers: { Origin: local.origins[surface], 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const get = (path, cookie) => local.testRequest('customer', path, { headers: cookie ? { Cookie: cookie } : {} });
  const submit = async email => {
    const response = await post('public', '/api/waitlist', { email, plan: 'personal', requestedSeats: 3, consent: true, organization: '', website: '' }); assert.equal(response.status, 202);
    const inbox = await local.testRequest('admin', '/api/access-admin/requests', { headers: { Authorization: `Bearer ${local.operatorToken}` } });
    return (await inbox.json()).requests.filter(row => row.email === email).at(-1).id;
  };
  const approve = async id => {
    const response = await post('admin', `/api/access-admin/requests/${id}/approve`, { maxUsers: 3 }, { Authorization: `Bearer ${local.operatorToken}` });
    assert.equal(response.status, 200); return response.json();
  };
  const start = async email => {
    const response = await post('customer', '/api/customer/start', { email }); assert.equal(response.status, 202);
    const result = await response.json();
    const messages = await readLocalMail(directory);
    const message = messages.filter(v => v.to === email.trim().toLowerCase()).at(-1);
    return { ...result, code: message?.text.match(/code is (\d{6})/)?.[1] };
  };
  const devices=new Map();
  const protect=response=>protectFixtureSession(local,response,devices);
  const complete = async challenge => protect(await post('customer', '/api/customer/complete', { challengeId: challenge.challengeId, code: challenge.code }));
  const restart = async () => { await local.close(); local = await createLocalSites({ directory }); return local; };
  return { local, directory, post, get, submit, approve, start, complete, restart, protect };
}
test('customer email sign-in lists only owned requests, recovers expired invitations, and leaves licensing unchanged', async t => {
  const f = await fixture(t), id = await f.submit('owner@example.com'), other = await f.submit('other@example.com');
  const invite = await f.approve(id); await f.approve(other);
  const key = await encryptionKey((await readFile(join(f.directory, 'intake-key'), 'utf8')).trim(), 'trials');
  const raw = await f.local.database.prepare('SELECT trial FROM access_requests WHERE id = ?').bind(id).first();
  const record = await unseal(raw.trial, key, `trial:${id}`);
  await f.local.database.prepare('UPDATE access_requests SET trial = ? WHERE id = ?').bind(await seal({ ...record, linkExpiresAt: '2020-01-01T00:00:00.000Z' }, key, `trial:${id}`), id).run();
  const old = await f.post('customer', '/api/customer/invitation', { requestId: id, token: invite.link.split('.').at(-1) }); assert.equal(old.status, 401);
  const challenge = await f.start(' OWNER@EXAMPLE.COM '); assert.match(challenge.code, /^\d{6}$/);
  const response = await f.complete(challenge); assert.equal(response.status, 200, await response.clone().text());
  const cookie = response.headers.get('set-cookie'); assert.match(cookie, /^__Host-127v-portal=/); assert.ok(cookie.includes('HttpOnly')); assert.ok(!cookie.includes('Domain='));
  const me = await (await f.get('/api/customer/me', cookie)).json(); assert.equal(me.email, 'owner@example.com'); assert.deepEqual(me.requests.map(v => v.id), [id]);
  assert.equal((await f.get(`/api/trials/${id}`, cookie)).status, 200);
  assert.equal((await f.get(`/api/trials/${other}`, cookie)).status, 401);
  const installerResponse = await f.post('customer', '/api/customer/installer-link', { requestId: id }, { Cookie: cookie }); assert.equal(installerResponse.status, 200);
  const installer = await installerResponse.json(); const grant = installer.link.split('.').at(-1);
  const fresh = await f.local.testRequest('customer', `/api/trials/${id}`, { headers: { Authorization: `Bearer ${grant}` } }); assert.equal(fresh.status, 200);
  const installerSession = await f.post('customer', '/api/customer/invitation', { requestId: id, token: grant });
  assert.equal((await (await f.get('/api/customer/me', installerSession.headers.get('set-cookie'))).json()).scope, 'installer');
  assert.equal((await f.post('customer', '/api/customer/installer-link', { requestId: other }, { Cookie: cookie })).status, 404);
  const unchanged = await f.local.database.prepare('SELECT trial FROM access_requests WHERE id = ?').bind(id).first();
  assert.equal((await unseal(unchanged.trial, key, `trial:${id}`)).activatedAt, record.activatedAt);
  assert.equal((await f.complete(challenge)).status, 403);
  const resumed = await f.restart();
  assert.equal((await resumed.testRequest('customer', '/api/customer/me', { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await f.post('customer', '/api/customer/logout', {}, { Cookie: cookie })).status, 200);
  assert.equal((await f.get('/api/customer/me', cookie)).status, 401);
  const ledger = await resumed.database.prepare('SELECT payload FROM customer_challenges LIMIT 1').first(); assert.equal(ledger, null);
  const outbox = await readFile(join(f.directory, 'customer-mail.jsonl'), 'utf8'); assert.ok(!outbox.includes(challenge.code)); assert.ok(!outbox.includes('owner@example.com'));
});
test('invitation sessions are request-scoped, rotate with invitations, and never grant admin privileges', async t => {
  const f = await fixture(t), id = await f.submit('same@example.com');
  const invite = await f.approve(id), next = await f.submit('same@example.com'); await f.approve(next);
  const response = await f.post('customer', '/api/customer/invitation', { requestId: id, token: invite.link.split('.').at(-1) }); assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  const me = await (await f.get('/api/customer/me', cookie)).json(); assert.equal(me.scope, 'invitation'); assert.deepEqual(me.requests.map(v => v.id), [id]);
  assert.equal((await f.get(`/api/trials/${next}`, cookie)).status, 401);
  assert.equal((await f.get('/api/access-admin/requests', cookie)).status, 404);
  assert.equal((await f.local.testRequest('admin', '/api/access-admin/requests', { headers: { Cookie: cookie } })).status, 401);
  assert.equal((await f.local.testRequest('public', '/api/customer/me', { headers: { Cookie: cookie } })).status, 404);
  const rotated = await f.post('admin', `/api/access-admin/requests/${id}/rotate`, {}, { Authorization: `Bearer ${f.local.operatorToken}` }); assert.equal(rotated.status, 200);
  assert.equal((await f.get(`/api/trials/${id}`, cookie)).status, 401);
  assert.deepEqual((await (await f.get('/api/customer/me', cookie)).json()).requests, []);
});
test('customer verification uses generic responses, bounded guesses, expiry and one-time challenges', async t => {
  const f = await fixture(t); await f.submit('known@example.com');
  const known = await f.start('known@example.com'), unknown = await f.start('unknown@example.com');
  assert.equal(known.message, unknown.message); assert.equal(unknown.code, undefined);
  const wrong = known.code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await f.complete({ ...known, code: wrong })).status, 403);
  assert.equal((await f.complete(known)).status, 403);
  const fresh = await f.start('known@example.com');
  await f.local.database.prepare('UPDATE customer_challenges SET expires_at = 1 WHERE id = ?').bind(fresh.challengeId).run();
  assert.equal((await f.complete(fresh)).status, 403);
  const denied = await f.post('customer', '/api/customer/start', { email: 'known@example.com' }, { Origin: f.local.origins.public }); assert.equal(denied.status, 403);
  assert.equal((await f.local.testRequest('public', '/api/customer/start', { method: 'POST', body: '{}' })).status, 404);
  const concurrent = await f.start('known@example.com');
  const responses = await Promise.all([f.complete(concurrent), f.complete(concurrent)]); assert.deepEqual(responses.map(v => v.status).sort(), [200, 403]);
  const cookie = responses.find(v => v.status === 200).headers.get('set-cookie');
  await f.local.database.prepare('UPDATE customer_sessions SET expires_at = 1').run();
  assert.equal((await f.get('/api/customer/me', cookie)).status, 401);
});
test('Manage passkeys verify signatures, support names and multiple devices, and revoke removed-key sessions', async t => {
  const f = await fixture(t);
  const id = await f.submit('owner@example.com');
  const invite = await f.approve(id);
  const emailSession = await f.complete(await f.start('owner@example.com'));
  const session = emailSession.headers.get('set-cookie').split(';')[0];
  const origin = f.local.origins.customer;
  const rpID = new URL(origin).hostname;
  const sha = value => createHash('sha256').update(value).digest();
  const b64 = value => Buffer.from(value).toString('base64url');
  const decode = value => Buffer.from(value, 'base64url');
  const post = (path, value, cookie = session) => f.post('customer', '/api/customer/passkeys' + path, value, { Cookie: cookie });
  async function begin(path, value, cookie = session) {
    const response = await post(path, value, cookie);
    assert.equal(response.status, 200, await response.clone().text());
    return { ...await response.json(), cookie: cookie + '; ' + response.headers.get('set-cookie').split(';')[0] };
  }
  const client = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  async function register(name, algorithm = -49, expectedStatus = 200, compatibility = 'pqc') {
    const start = await begin('/register/options', { name, compatibility });
    assert.equal(start.options.pubKeyCredParams.some(value => value.alg === algorithm), expectedStatus === 200);
    const pair = algorithm === -49 ? generateKeyPairSync('ml-dsa-65') : generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = pair.publicKey.export({ format: 'jwk' });
    const credentialID = randomBytes(32);
    const publicKey = isoCBOR.encode(algorithm === -49 ? new Map([[1, 7], [3, -49], [-1, decode(jwk.pub)]]) : new Map([[1, 2], [3, -7], [-1, 1], [-2, decode(jwk.x)], [-3, decode(jwk.y)]]));
    const size = Buffer.alloc(2); size.writeUInt16BE(credentialID.length);
    const authData = Buffer.concat([sha(rpID), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), size, credentialID, publicKey]);
    const credential = { id: b64(credentialID), rawId: b64(credentialID), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64(client('webauthn.create', start.options.challenge)), transports: ['internal'],
        attestationObject: b64(isoCBOR.encode(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))) } };
    const response = await post('/register/verify', { challengeId: start.challengeId, credential }, start.cookie);
    assert.equal(response.status, expectedStatus, await response.clone().text());
    assert.equal((await post('/register/verify', { challengeId: start.challengeId, credential }, start.cookie)).status, 403);
    return { pair, algorithm, id: b64(credentialID), userHandle: start.options.user.id };
  }
  function assertion(key, options, bad = false) {
    const clientData = client('webauthn.get', options.challenge);
    const authData = Buffer.concat([sha(rpID), Buffer.from([0x05]), Buffer.alloc(4)]);
    const signature = sign(key.algorithm === -49 ? null : 'sha256', Buffer.concat([authData, sha(clientData)]), key.pair.privateKey);
    if (bad) signature[signature.length - 1] ^= 1;
    return { id: key.id, rawId: key.id, type: 'public-key', clientExtensionResults: {}, response: {
      clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature), userHandle: key.userHandle } };
  }
  async function login(key, bad = false) {
    const start = await begin('/login/options', {}, '');
    return f.protect(await post('/login/verify', { challengeId: start.challengeId, credential: assertion(key, start.options, bad) }, start.cookie));
  }
  await register('Classical-only credential', -7, 403);
  const legacy = await register('Legacy browser', -7, 200, 'legacy');
  assert.equal((await login(legacy)).status,200);
  const legacyList=await (await f.get('/api/customer/passkeys',session)).json();
  await post('/remove',{id:legacyList.passkeys.find(v=>v.name==='Legacy browser').id});
  const first = await register('Laptop');
  const second = await register('Phone', -49);
  const expired = await begin('/login/options', {}, '');
  await f.local.database.prepare('UPDATE customer_passkey_challenges SET expires_at = 0 WHERE id = ?').bind(expired.challengeId).run();
  assert.equal((await post('/login/verify', { challengeId: expired.challengeId, credential: assertion(first, expired.options) }, expired.cookie)).status, 403);
  const wrongOrigin = await begin('/login/options', {}, '');
  assert.equal((await f.post('customer', '/api/customer/passkeys/login/verify',
    { challengeId: wrongOrigin.challengeId, credential: assertion(first, wrongOrigin.options) },
    { Cookie: wrongOrigin.cookie, Origin: 'https://evil.example' })).status, 403);
  let list = await (await f.get('/api/customer/passkeys', session)).json();
  assert.deepEqual(list.passkeys.map(key => key.name), ['Laptop', 'Phone']);
  await f.submit('other@example.com');
  const otherLogin = await f.complete(await f.start('other@example.com'));
  const otherCookie = otherLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/rename', { id: list.passkeys[0].id, name: 'Stolen' }, otherCookie)).status, 404);
  assert.equal((await post('/remove', { id: list.passkeys[0].id }, otherCookie)).status, 200);
  assert.equal((await (await f.get('/api/customer/passkeys', session)).json()).passkeys.length, 2);
  const invitation = await f.post('customer', '/api/customer/invitation', { requestId: id, token: invite.link.split('.').at(-1) });
  assert.equal((await post('/register/options', { name: 'Intruder' }, invitation.headers.get('set-cookie'))).status, 401);
  assert.equal((await login(first, true)).status, 403);
  const signed = await login(first);
  assert.equal(signed.status, 200, await signed.clone().text());
  const passkeySession = signed.headers.get('set-cookie').split(';')[0];
  const me = await (await f.get('/api/customer/me', passkeySession)).json();
  assert.equal(me.email, 'owner@example.com');
  assert.equal((await post('/rename', { id: list.passkeys[0].id, name: 'Work laptop' }, passkeySession)).status, 200);
  assert.equal((await post('/remove', { id: list.passkeys[0].id }, passkeySession)).status, 200);
  assert.equal((await f.get('/api/customer/me', passkeySession)).status, 401);
  assert.equal((await login(first)).status, 403);
  assert.equal((await login(second)).status, 200);
  list = await (await f.get('/api/customer/passkeys', session)).json();
  assert.deepEqual(list.passkeys.map(key => key.name), ['Phone']);
  const sessionToken = session.split('=')[1];
  const sessionID = createHash('sha256').update(origin + '\0' + sessionToken).digest('hex');
  const portalKey = await encryptionKey((await readFile(join(f.directory, 'intake-key'), 'utf8')).trim(), 'customer-portal');
  const oldPrincipal=await f.local.database.prepare('SELECT principal FROM customer_sessions WHERE id = ?').bind(sessionID).first();
  const stale={...await unseal(oldPrincipal.principal,portalKey,'customer-session:'+sessionID),authenticatedAt:Date.now()-11*60000};
  await f.local.database.prepare('UPDATE customer_sessions SET principal = ? WHERE id = ?')
    .bind(await seal(stale, portalKey, 'customer-session:' + sessionID), sessionID).run();
  assert.equal((await post('/register/options', { name: 'Late' })).status, 403);
});


for(const algorithm of [-7,-257])test(`retained v0.1.27 passkey ${algorithm} completes retirement, fresh download, activation and signed validation`,async t=>{
 const f=await fixture(t),email='retained_'+randomBytes(5).toString('hex')+'@example.invalid';
 const requestId=await f.submit(email),invitation=await f.approve(requestId),base='/api/trials/'+requestId;
 const initialToken=invitation.link.split('.').at(-1),oldId=randomUUID();
 const call=(path,value,bearer,cookie)=>f.local.testRequest('customer',path,{method:value===undefined?'GET':'POST',headers:{Origin:f.local.origins.customer,'Content-Type':'application/json','X-127Vaults-Installer-Version':'0.1.28',...(bearer?{Authorization:'Bearer '+bearer}:{}),...(cookie?{Cookie:cookie}:{})},...(value===undefined?{}:{body:JSON.stringify(value)})});
 assert.equal((await call(base+'/activate',{installationId:oldId},initialToken)).status,200);
 const original=await (await call(base,undefined,initialToken)).json();
 const origin=f.local.origins.customer,rpID=new URL(origin).hostname;
 const intake=(await readFile(join(f.directory,'intake-key'),'utf8')).trim();
 const account=await limitIdentity(await limiterKey(intake),`passkey-account:${origin}:${email}`);
 const pair=algorithm===-7?generateKeyPairSync('ec',{namedCurve:'prime256v1'}):generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk=pair.publicKey.export({format:'jwk'}),decode=v=>Buffer.from(v,'base64url');
 const publicKey=isoCBOR.encode(algorithm===-7?new Map([[1,2],[3,-7],[-1,1],[-2,decode(jwk.x)],[-3,decode(jwk.y)]]):new Map([[1,3],[3,-257],[-1,decode(jwk.n)],[-2,decode(jwk.e)]]));
 const credentialID=randomBytes(32).toString('base64url'),id=createHash('sha256').update(credentialID).digest('hex');
 // Seed the unchanged v0.1.27 encrypted row shape, rather than registering a new passkey.
 const payload=await seal({email,origin,name:'Retained v0.1.27 credential',credentialID,publicKey:Buffer.from(publicKey).toString('base64url'),transports:['internal']},await encryptionKey(intake,'customer-portal'),'customer-passkey:'+id);
 await f.local.database.prepare('INSERT INTO customer_passkeys (id,account,payload,counter,created_at) VALUES (?,?,?,?,?)').bind(id,account,payload,0,Date.now()).run();
 let counter=0;
 async function signIn(){
  const started=await call('/api/customer/passkeys/login/options',{}),challenge=await started.json();assert.equal(started.status,200);
  const clientData=Buffer.from(JSON.stringify({type:'webauthn.get',challenge:challenge.options.challenge,origin,crossOrigin:false}));
  const count=Buffer.alloc(4);count.writeUInt32BE(++counter);
  const authData=Buffer.concat([createHash('sha256').update(rpID).digest(),Buffer.from([5]),count]);
  const signature=sign('sha256',Buffer.concat([authData,createHash('sha256').update(clientData).digest()]),pair.privateKey);
  const credential={id:credentialID,rawId:credentialID,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:clientData.toString('base64url'),authenticatorData:authData.toString('base64url'),signature:signature.toString('base64url'),userHandle:account}};
  const signed=await f.protect(await call('/api/customer/passkeys/login/verify',{challengeId:challenge.challengeId,credential},undefined,started.headers.get('set-cookie').split(';')[0]));
  assert.equal(signed.status,200,await signed.clone().text());return signed.headers.get('set-cookie').split(';')[0];
 }
 const cookie=await signIn();assert.equal((await f.get('/api/customer/me',cookie)).status,200);
 const before=await (await call('/api/customer/installer-link',{requestId},undefined,cookie)).json();const oldGrant=before.link.split('.').at(-1);
 const retire=()=>call(base+'/retire-installation',{installationId:oldId,retired:true},undefined,cookie);
 const retired=await retire();assert.equal(retired.status,200,await retired.clone().text());assert.equal((await retired.json()).replacementReady,true);assert.equal((await retire()).status,200);
 for(const token of [initialToken,oldGrant])assert.equal((await call(base+'/installer',undefined,token)).status,401,'old setup grants are invalidated');
 const generated=await call('/api/customer/installer-link',{requestId},undefined,cookie);assert.equal(generated.status,200);
 const grant=(await generated.json()).link.split('.').at(-1),metadataResponse=await call(base+'/installer',undefined,grant);assert.equal(metadataResponse.status,200);
 const metadata=await metadataResponse.json();assert.equal(metadata.installationId,null);assert.equal(metadata.licenseExpiresAt,original.expiresAt);
 const asset=metadata.artifacts.find(v=>v.id==='server');assert.ok(asset);
 const downloaded=await call(base+'/artifacts/'+asset.id,undefined,grant);assert.equal(downloaded.status,200);
 const bytes=Buffer.from(await downloaded.arrayBuffer());assert.equal(bytes.length,asset.sizeBytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),asset.sha256);
 const installationId=randomUUID();assert.equal((await call(base+'/activate',{installationId},grant)).status,200);
 const license=await (await call(base+'/license',undefined,grant)).text(),keys=await (await call(base+'/public-keys',undefined,grant)).json();
 const claims=verifyLicenseFile(license,keys,installationId);assert.equal(claims.expiresAt,original.expiresAt);assert.equal(claims.maxActiveUsers,original.maxUsers);
 const config=await (await call(base+'/subscription',undefined,grant)).json();
 const checked=await call(new URL(config.refreshUrl).pathname,{installationId},config.refreshToken);assert.equal(checked.status,200,await checked.clone().text());
 const result=await checked.json();verifyLicenseValidationFile(result.validation,keys,installationId,verifyLicenseFile(result.license,keys,installationId));
 assert.equal((await call(base+'/retire-installation',{installationId,retired:true},undefined,cookie)).status,200,'a failed replacement can be retired again without JSON');
 assert.equal((await call(base+'/installer',undefined,grant)).status,401);
 assert.equal((await f.get('/api/customer/me',await signIn())).status,200,'the retained passkey still signs in after repeat retirement');
});
