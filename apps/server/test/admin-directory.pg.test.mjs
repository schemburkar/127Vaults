import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { schemaSql } from '../src/schema.mjs';
import { directoryInput, readDirectory } from '../src/admin/directory.mjs';
import { readInsights } from '../src/admin/insights.mjs';
import { validResponse } from '../admin/api.js';

// Opt-in only: the wrapper creates an empty, in-memory PostgreSQL container.
const url = process.env.VAULTS_ADMIN_TEST_DATABASE_URL;
test('PostgreSQL admin directory covers every account, literal searches and device lifecycle filters', { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const tenant = randomUUID();
  const input = (kind, values = {}) => directoryInput(new URLSearchParams(values), kind);
  try {
    // Never overwrite a populated database, even if a caller supplies the wrong URL.
    const schemas = await pool.query("SELECT nspname FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg_%'");
    const tables = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public'");
    assert.equal(schemas.rowCount, 0, 'Requires a new empty fixture database');
    assert.equal(tables.rowCount, 0, 'Requires an empty public schema');
    await pool.query(schemaSql);
    await pool.query('INSERT INTO vaults.installation(id) VALUES($1)', [tenant]);
    await pool.query(`INSERT INTO vaults.accounts(tenant_id,id,username,display_name,email,server_role,enrollment_state,email_verified,created_at)
      SELECT $1,('00000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,'user' || lpad(i::text,3,'0'),
        CASE WHEN i=136 THEN 'Literal %_ markers café' ELSE 'Person ' || i END,'user' || i || '@example.invalid',
        CASE WHEN i=0 THEN 'owner' ELSE 'user' END,CASE WHEN i%5=0 THEN 'pending' ELSE 'active' END,i%3<>0,
        '2026-10-10 00:00:00+00'::timestamptz
      FROM generate_series(0,136) i`, [tenant]);
    await pool.query(`INSERT INTO vaults.devices(tenant_id,account_id,id,signing_public_key,credential_epoch,credential_epoch_seen,lifecycle_status,protection_class,credential_state,revoked_at,created_at)
      SELECT tenant_id,id,('d0000000-0000-4000-8000-' || right(id::text,12))::uuid,decode(repeat('ab',32),'hex'),1,1,
        CASE right(id::text,12)::int%4 WHEN 0 THEN 'active' WHEN 1 THEN 'revoked' WHEN 2 THEN 'replaced' ELSE 'pending' END,
        CASE right(id::text,12)::int%4 WHEN 0 THEN 'unknown' WHEN 1 THEN 'software' WHEN 2 THEN 'platform' ELSE 'hardware' END,
        CASE WHEN right(id::text,12)::int%3=0 THEN 'rotation_required' ELSE 'current' END,
        CASE WHEN right(id::text,12)::int%4 IN (1,2) THEN now() ELSE NULL END,created_at
      FROM vaults.accounts`);
    const seen = [];
    for (let page = 1; page <= 6; page++) {
      const data = await readDirectory(pool, 'users', input('users', { page: String(page) }));
      assert.equal(data.total, 137);
      assert.equal(data.pageCount, 6);
      assert.equal(data.page, page);
      assert.equal(data.users.length, page === 6 ? 12 : 25);
      seen.push(...data.users.map(account => account.id));
    }
    assert.equal(new Set(seen).size, 137, 'Equal timestamps must not repeat or omit records between pages');
    assert.deepEqual(seen, [...seen].sort());
    await pool.query(`INSERT INTO vaults.authentication_failures(tenant_id,account_id,admin_locked,delayed_until)
      VALUES($1,$2,true,now()-interval '1 hour'),($1,$3,false,now()+interval '1 hour'),($1,$4,false,now()-interval '1 hour')`,
    [tenant, seen[1], seen[2], seen[3]]);
    const blocked = await readDirectory(pool, 'users', input('users', { signIn: 'blocked' }));
    assert.deepEqual(blocked.users.map(account => account.signInStatus), ['locked', 'delayed']);
    assert.equal(blocked.users[0].signInRetryAt, null);
    assert.ok(blocked.users[1].signInRetryAt > new Date());
    const expiredDelay = await readDirectory(pool, 'users', input('users', { q: seen[3] }));
    assert.equal(expiredDelay.users[0].signInStatus, 'clear');
    await pool.query("UPDATE vaults.accounts SET created_at='2025-01-01 00:00:00+00' WHERE id=$1", [seen[136]]);
    const oldestAccount = await readDirectory(pool, 'users', input('users', { sort: 'oldest' }));
    assert.equal(oldestAccount.users[0].id, seen[136]);
    const byUsername = await readDirectory(pool, 'users', input('users', { sort: 'username' }));
    assert.equal(byUsername.users[0].username, 'user000');
    await pool.query("UPDATE vaults.devices SET created_at='2025-01-01 00:00:00+00' WHERE account_id=$1", [seen[136]]);
    const oldestDevice = await readDirectory(pool, 'devices', input('devices', { sort: 'oldest' }));
    assert.equal(oldestDevice.devices[0].username, 'user136');
    const byAccount = await readDirectory(pool, 'devices', input('devices', { sort: 'account' }));
    assert.equal(byAccount.devices[0].username, 'user000');
    const literal = await readDirectory(pool, 'users', input('users', { q: '%_' }));
    assert.equal(literal.total, 1, 'SQL wildcard characters are literal search text');
    assert.equal(literal.users[0].username, 'user136');
    const injection = await readDirectory(pool, 'users', input('users', { q: "' OR true --" }));
    assert.equal(injection.total, 0);
    const email = await readDirectory(pool, 'users', input('users', { q: 'USER136@EXAMPLE.INVALID' }));
    assert.equal(email.total, 1);
    const idSearch = await readDirectory(pool, 'users', input('users', { q: seen[136] }));
    assert.equal(idSearch.total, 1);
    const pending = await readDirectory(pool, 'users', input('users', { status: 'pending', role: 'user', pageSize: '100' }));
    assert.equal(pending.total, 27);
    assert.ok(pending.users.every(account => account.role === 'user' && account.status === 'pending'));
    const owner = await readDirectory(pool, 'users', input('users', { role: 'owner' }));
    assert.equal(owner.users[0].deviceCount, 1);
    const revoked = await readDirectory(pool, 'devices', input('devices', { status: 'revoked', protection: 'software', pageSize: '100' }));
    assert.equal(revoked.total, 34);
    assert.ok(revoked.devices.every(device => device.revokedAt && device.status === 'revoked' && device.protection === 'software'));
    const scoped = await readDirectory(pool, 'devices', input('devices', { accountId: seen[136] }));
    assert.equal(scoped.total, 1);
    assert.equal(scoped.devices[0].username, 'user136');
    assert.equal(scoped.devices[0].lastSignInAt, null);
    assert.equal(scoped.devices[0].activeSessions, 0);
    await pool.query(`INSERT INTO vaults.authentication_credentials
      (tenant_id,account_id,opaque_record,wrapped_root_descriptor,wrapped_root_envelope)
      VALUES($1,$2,decode(repeat('ab',192),'hex'),'','')`, [tenant, seen[136]]);
    await pool.query(`INSERT INTO vaults.sessions
      (tenant_id,account_id,device_id,token_digest,csrf_digest,csrf_cipher,credential_epoch,created_at,expires_at,revoked_at)
      SELECT $1,$2,$3,decode(repeat(marker,32),'hex'),decode(repeat('ab',32),'hex'),decode(repeat('ab',60),'hex'),
        epoch,now()-age,now()+remaining,revoked_at
      FROM (VALUES ('01',1,interval '1 hour',interval '1 hour',NULL::timestamptz),
        ('02',1,interval '30 minutes',interval '1 hour',now()),
        ('03',2,interval '45 minutes',interval '1 hour',NULL),
        ('04',1,interval '3 hours',interval '-1 hour',NULL)) AS fixture(marker,epoch,age,remaining,revoked_at)`,
    [tenant, seen[136], scoped.devices[0].id]);
    const [device] = (await readDirectory(pool, 'devices', input('devices', { accountId: seen[136] }))).devices;
    assert.equal(device.activeSessions, 1, 'Expired, revoked and stale sessions are excluded');
    const last = await pool.query("SELECT created_at FROM vaults.sessions WHERE token_digest=decode(repeat('02',32),'hex')");
    assert.deepEqual(device.lastSignInAt, last.rows[0].created_at);
    const deviceSearch = await readDirectory(pool, 'devices', input('devices', { q: scoped.devices[0].id }));
    assert.equal(deviceSearch.total, 1);
    const rotation = await readDirectory(pool, 'devices', input('devices', { status: 'active', credential: 'rotation_required', pageSize: '100' }));
    assert.equal(rotation.total, 12);
    assert.ok(rotation.devices.every(device => device.status === 'active' && device.credentialState === 'rotation_required'));
    const clamped = await readDirectory(pool, 'devices', input('devices', { accountId: seen[136], page: '1000' }));
    assert.equal(clamped.page, 1);
    const before = await pool.query('SELECT count(*)::int AS total FROM vaults.accounts');
    assert.equal(before.rows[0].total, 137, 'Directory reads must preserve all account rows');
    // One record may invite several recipients. Status belongs to each recipient.
    const invitationId = randomUUID(), expiredId = randomUUID(), revokedId = randomUUID();
    for (const [id, expired, revokedFlag] of [[invitationId, false, false], [expiredId, true, false], [revokedId, false, true]]) {
      await pool.query(`INSERT INTO vaults.invitation_records(tenant_id,id,token_digest,created_by,created_at,expires_at,revoked_at)
        VALUES($1,$2,$3,$4,now()-interval '2 days',now()+$5::interval,CASE WHEN $6 THEN now() ELSE NULL END)`,
      [tenant, id, Buffer.alloc(32, id === invitationId ? 1 : id === expiredId ? 2 : 3), seen[0], expired ? '-1 day' : '1 day', revokedFlag]);
    }
    for (const [id, email, redeemed] of [[invitationId, 'pending@example.invalid', false], [invitationId, 'redeemed@example.invalid', true], [expiredId, 'expired@example.invalid', false], [revokedId, 'revoked@example.invalid', false], [revokedId, 'completed@example.invalid', true]]) {
      await pool.query(`INSERT INTO vaults.invitation_emails(tenant_id,id,email,redeemed_at,account_id) VALUES($1,$2,$3,CASE WHEN $4 THEN now() ELSE NULL END,CASE WHEN $4 THEN $5::uuid ELSE NULL END)`, [tenant, id, email, redeemed, seen[1]]);
    }
    const invitations = await readDirectory(pool, 'invitations', input('invitations'));
    assert.equal(invitations.total, 5);
    assert.equal(new Set(invitations.invitations.map(row => row.email)).size, 5);
    for (const [status, total] of [['pending', 1], ['redeemed', 2], ['expired', 1], ['revoked', 1]]) {
      const matches = await readDirectory(pool, 'invitations', input('invitations', { status }));
      assert.equal(matches.total, total, status);
      assert.ok(matches.invitations.every(row => row.status === status));
    }
    const inviter = await readDirectory(pool, 'invitations', input('invitations', { q: 'USER000' }));
    assert.equal(inviter.total, 5);
    const checkedAt = new Date('2026-10-11T04:00:00.000Z');
    await pool.query(`UPDATE vaults.sessions SET created_at='2026-10-10T23:00:00Z', expires_at='2026-10-11T02:00:00Z'`);
    const insights = await readInsights(pool, checkedAt);
    const response = JSON.parse(JSON.stringify(insights));
    assert.equal(validResponse('insights', 'GET', response), true);
    assert.equal(validResponse('insights', 'GET', { ...response, activity: response.activity.slice(1) }), false);
    assert.equal(validResponse('insights', 'GET', { ...response, storageBytes: -1 }), false);
    assert.deepEqual(insights.activity[0], { day: '2026-09-27', accounts: 0, devices: 0, signingIn: 0 });
    assert.deepEqual(insights.activity.at(-1), { day: '2026-10-10', accounts: 136, devices: 136, signingIn: 1 });
    assert.equal(insights.accounts.pending, 28);
    assert.equal(insights.devices.rotationRequired, 12);
    assert.equal(insights.devices.unknownProtection, 35);
    assert.ok(insights.storageBytes > 0);
    assert.deepEqual(Object.keys(insights).sort(), ['accounts', 'activity', 'checkedAt', 'devices', 'storageBytes']);
    const target = await readDirectory(pool, 'invitations', input('invitations', { q: 'pending@example.invalid' }));
    assert.equal(target.total, 1);
    assert.equal(target.invitations[0].id, invitationId);
    assert.doesNotMatch(JSON.stringify(invitations), /token_digest|verification_code/);
    const soonest = await readDirectory(pool, 'invitations', input('invitations', { sort: 'expires' }));
    assert.equal(soonest.invitations[0].email, 'expired@example.invalid');
    const byEmail = await readDirectory(pool, 'invitations', input('invitations', { sort: 'email' }));
    assert.equal(byEmail.invitations[0].email, 'completed@example.invalid');
    // Revoke one device between the count and row reads using another
    // connection. A response must see one consistent snapshot, then a fresh
    // request must see the revocation without blocking the lifecycle write.
    let changed = false;
    const concurrentPool = { async connect() {
      const client = await pool.connect();
      return { async query(sql, values) {
        const result = await client.query(sql, values);
        if (!changed && sql.startsWith('SELECT count') && sql.includes('FROM vaults.devices')) {
          changed = true;
          await pool.query("UPDATE vaults.devices SET lifecycle_status='revoked',revoked_at=now() WHERE account_id=$1", [seen[136]]);
        }
        return result;
      }, release(discard) { client.release(discard); } };
    } };
    const snapshot = await readDirectory(concurrentPool, 'devices', input('devices', { status: 'active', pageSize: '100' }));
    assert.equal(snapshot.total, 35);
    assert.equal(snapshot.devices.length, 35);
    assert.equal(snapshot.devices.find(device => device.username === 'user136').status, 'active');
    const fresh = await readDirectory(pool, 'devices', input('devices', { status: 'active', pageSize: '100' }));
    assert.equal(fresh.total, 34);
    assert.equal(fresh.devices.length, 34);
    assert.equal(fresh.devices.some(device => device.username === 'user136'), false);
  } finally { await pool.end(); }
});
