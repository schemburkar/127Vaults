import test from 'node:test';
import assert from 'node:assert/strict';
import {
  schemaChecksum, schemaV1Checksum, schemaV2Checksum, schemaV3Checksum, schemaV4Checksum, schemaV5Checksum, schemaV6Checksum, schemaV2MigrationSql, schemaV3MigrationSql, schemaV4MigrationSql, schemaV5MigrationSql, schemaV6MigrationSql, schemaV7MigrationSql, schemaV7Checksum, schemaV8MigrationSql, schemaV8Checksum, schemaV9MigrationSql, schemaV9Checksum, schemaV10MigrationSql, schemaV10Checksum, schemaV11MigrationSql, schemaV11Checksum, schemaV12MigrationSql, requireSchema
} from '../src/schema.mjs';
import { MANIFEST_ERROR, migrateSchema1To2, migrateSchema2To3, migrateSchema3To4, migrateSchema4To5, migrateSchema5To6, migrateSchema6To7, migrateSchema7To8, migrateSchema8To9, migrateSchema9To10, migrateSchema10To11, migrateSchema11To12, schemaStatus } from '../src/schema-migration.mjs';

const counts = { accounts: '2', devices: '2', sessions: '1', vaults: '1', items: '3' };
test('schema 12 retains legacy history and adds versioned PQ signing evidence transactionally',async()=>{
 for(const dryRun of [true,false]){
  const c=new MigrationClient({version:11,checksum:schemaV11Checksum});
  assert.deepEqual(await migrateSchema11To12(c,{dryRun}),{from:11,to:12,dryRun});
  assert.ok(c.calls.some(x=>x.sql===schemaV12MigrationSql));assert.equal(c.calls.at(-2).parameters[0],schemaChecksum);
  assert.equal(c.calls.at(-1).sql,dryRun?'ROLLBACK':'COMMIT');
 }
 await assert.rejects(migrateSchema11To12(new MigrationClient({version:11,checksum:'0'.repeat(64)})),/migration refused/);
});
test('schema 11 PQ key migration is additive, rehearsable and refuses changed manifests', async () => {
  for (const dryRun of [true, false]) {
    const client = new MigrationClient({ version: 10, checksum: schemaV10Checksum });
    assert.deepEqual(await schemaStatus(client), { state: 'migration-required', version: 10 });
    assert.deepEqual(await migrateSchema10To11(client, { dryRun }), { from: 10, to: 11, dryRun });
    assert.ok(client.calls.some(call => call.sql === schemaV11MigrationSql));
    assert.equal(client.calls.at(-2).parameters[0], schemaV11Checksum);
    assert.equal(client.calls.at(-1).sql, dryRun ? 'ROLLBACK' : 'COMMIT');
  }
  await assert.rejects(migrateSchema10To11(new MigrationClient({ version: 10, checksum: '0'.repeat(64) })), /migration refused/);
});
class MigrationClient {
  constructor({ version = 1, checksum = schemaV1Checksum, invalid = '0', cloud = false } = {}) {
    this.version = version; this.checksum = checksum; this.invalid = invalid; this.cloud = cloud; this.calls = [];
  }
  async query(sql, parameters) {
    this.calls.push({ sql, parameters });
    if (sql.includes("to_regclass('vaults.schema_version')")) return { rows: [{ relation: 'vaults.schema_version' }], rowCount: 1 };
    if (sql.startsWith('SELECT version, checksum')) return { rows: [{ version: this.version, checksum: this.checksum }], rowCount: 1 };
    if (sql.includes("nspname='cloud'")) return { rows: [{ present: this.cloud }], rowCount: 1 };
    if (sql.startsWith('SELECT count(*)::int invalid')) return { rows: [{ invalid: this.invalid }], rowCount: 1 };
    if (sql.startsWith('SELECT\n  (SELECT count(*)')) return { rows: [counts], rowCount: 1 };
    if (sql.startsWith('SELECT\n    (SELECT count(*)')) return { rows: [{ count: this.invalid }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }
}

test('frozen schema-1 checksum and schema-2 recipe checksum are distinct', () => {
  assert.match(schemaV1Checksum, /^[0-9a-f]{64}$/);
  assert.match(schemaChecksum, /^[0-9a-f]{64}$/);
  assert.notEqual(schemaChecksum, schemaV1Checksum);
});

test('migration refuses an unknown version or checksum before DDL', async () => {
  for (const input of [{ version: 3 }, { checksum: '0'.repeat(64) }]) {
    const client = new MigrationClient(input);
    await assert.rejects(migrateSchema1To2(client), { message: MANIFEST_ERROR });
    assert.equal(client.calls.some(call => call.sql === schemaV2MigrationSql), false);
    assert.equal(client.calls.at(-1).sql, 'ROLLBACK');
  }
});

test('migration locks, validates, writes manifest last, and commits', async () => {
  const client = new MigrationClient();
  assert.deepEqual(await migrateSchema1To2(client), { from: 1, to: 2, dryRun: false });
  const sql = client.calls.map(call => call.sql);
  assert.deepEqual(sql.slice(0, 4), ['BEGIN', "SET LOCAL lock_timeout = '5s'", 'SELECT pg_advisory_xact_lock(127, 1)', 'SELECT version, checksum FROM vaults.schema_version FOR UPDATE']);
  assert.equal(sql.at(-2), 'UPDATE vaults.schema_version SET version=2, checksum=$1 WHERE singleton=true');
  assert.equal(client.calls.at(-2).parameters[0], schemaV2Checksum);
  assert.equal(sql.at(-1), 'COMMIT');
});

test('dry run executes complete migration then rolls back', async () => {
  const client = new MigrationClient();
  assert.deepEqual(await migrateSchema1To2(client, { dryRun: true }), { from: 1, to: 2, dryRun: true });
  assert.equal(client.calls.some(call => call.sql === schemaV2MigrationSql), true);
  assert.equal(client.calls.at(-1).sql, 'ROLLBACK');
});

test('schema status and runtime requirement distinguish known manifests', async () => {
  assert.deepEqual(await schemaStatus(new MigrationClient()), { state: 'migration-required', version: 1 });
  const old = new MigrationClient({ version: 2, checksum: schemaV2Checksum });
  assert.deepEqual(await schemaStatus(old), { state: 'migration-required', version: 2 });
  assert.deepEqual(await schemaStatus(new MigrationClient({ version: 3, checksum: schemaV3Checksum })), { state: 'migration-required', version: 3 });
  assert.deepEqual(await schemaStatus(new MigrationClient({ version: 4, checksum: schemaV4Checksum })), { state: 'migration-required', version: 4 });
  assert.deepEqual(await schemaStatus(new MigrationClient({ version: 5, checksum: schemaV5Checksum })), { state: 'migration-required', version: 5 });
  const current = new MigrationClient({ version: 12, checksum: schemaChecksum });
  assert.deepEqual(await schemaStatus(current), { state: 'current', version: 12 });
  await requireSchema(current);
  await assert.rejects(requireSchema(new MigrationClient({ version: 12, checksum: schemaChecksum, cloud: true })), /Cloud database cannot be served/);
  await assert.rejects(requireSchema(new MigrationClient()), /automatic upgrades are disabled/);
});

test('schema 3 migration is transactional and creates bounded enrollment rendezvous', async () => {
  const client = new MigrationClient({ version: 2, checksum: schemaV2Checksum });
  assert.deepEqual(await migrateSchema2To3(client), { from: 2, to: 3, dryRun: false });
  assert.ok(schemaV3MigrationSql.includes('poll_token_digest bytea NOT NULL'));
  assert.ok(schemaV3MigrationSql.includes('proposed_signing_public_key bytea NOT NULL'));
  assert.equal(client.calls.at(-2).parameters[0], schemaV3Checksum);
  assert.equal(client.calls.at(-1).sql, 'COMMIT');
});

test('schema 4 migration permits multiple vaults without changing item rows', async () => {
  const client = new MigrationClient({ version: 3, checksum: schemaV3Checksum });
  assert.deepEqual(await migrateSchema3To4(client), { from: 3, to: 4, dryRun: false });
  assert.ok(schemaV4MigrationSql.includes('DROP CONSTRAINT private_vaults_tenant_id_account_id_key'));
  assert.equal(client.calls.at(-2).parameters[0], schemaV4Checksum);
  assert.equal(client.calls.at(-1).sql, 'COMMIT');
});

test('schema 5 migration adds opaque account settings without changing vault rows', async () => {
  const client = new MigrationClient({ version: 4, checksum: schemaV4Checksum });
  assert.deepEqual(await migrateSchema4To5(client), { from: 4, to: 5, dryRun: false });
  assert.ok(schemaV5MigrationSql.includes('envelope bytea NOT NULL'));
  assert.equal(client.calls.at(-2).parameters[0], schemaV5Checksum);
});

test('schema 6 migration adds recoverable retirement without changing vault or item rows', async () => {
  const client = new MigrationClient({ version: 5, checksum: schemaV5Checksum });
  assert.deepEqual(await migrateSchema5To6(client), { from: 5, to: 6, dryRun: false });
  assert.ok(schemaV6MigrationSql.includes('retirement_choice'));
  assert.ok(schemaV6MigrationSql.includes('private_vault_move_items'));
  assert.equal(client.calls.at(-2).parameters[0], schemaV6Checksum);
});

test('schema 7 requires the frozen schema-6 checksum and validates active ownership before committing', async () => {
  const client = new MigrationClient({ version: 6, checksum: schemaV6Checksum });
  assert.deepEqual(await migrateSchema6To7(client), { from: 6, to: 7, dryRun: false });
  assert.ok(client.calls.some(call => call.sql === schemaV7MigrationSql));
  assert.equal(client.calls.at(-2).parameters[0], schemaV7Checksum);
  assert.deepEqual(await schemaStatus(new MigrationClient({ version: 6, checksum: schemaV6Checksum })), { state: 'migration-required', version: 6 });
  await assert.rejects(migrateSchema6To7(new MigrationClient({ version: 6, checksum: schemaV6Checksum, invalid: '1' })), /invariant validation failed/);
  await assert.rejects(migrateSchema6To7(new MigrationClient({ version: 6, checksum: '0'.repeat(64) })), /migration refused/);
});

test('schema 8 preserves content and only extends audit actions, with a frozen v7 migration base', async () => {
  assert.deepEqual(await schemaStatus(new MigrationClient({ version: 7, checksum: schemaV7Checksum })), { state: 'migration-required', version: 7 });
  for (const dryRun of [true, false]) {
    const client = new MigrationClient({ version: 7, checksum: schemaV7Checksum });
    assert.deepEqual(await migrateSchema7To8(client, { dryRun }), { from: 7, to: 8, dryRun });
    assert.ok(client.calls.some(call => call.sql === schemaV8MigrationSql));
    assert.equal(client.calls.at(-2).parameters[0], schemaV8Checksum);
    assert.equal(client.calls.at(-1).sql, dryRun ? 'ROLLBACK' : 'COMMIT');
  }
  assert.match(schemaV8MigrationSql, /'item.delete'/);
  assert.doesNotMatch(schemaV8MigrationSql, /DELETE FROM|TRUNCATE|UPDATE vaults\.private_/);
  await assert.rejects(migrateSchema7To8(new MigrationClient({ version: 7, checksum: '0'.repeat(64) })), /migration refused/);
});

test('DDL retains bounded cryptographic fields, idempotency, FKs, and legacy backfill', () => {
  for (const fragment of [
    'octet_length(proposed_signing_public_key)=32',
    'octet_length(signature)=64',
    'UNIQUE (tenant_id,vault_id,operation_id)',
    'REFERENCES vaults.private_vaults(tenant_id,id)',
    'credential_epoch_seen = credential_epoch',
    "ADD COLUMN active boolean GENERATED ALWAYS AS (lifecycle_status = 'active') STORED",
    'INSERT INTO vaults.sync_vault_state',
    "CHECK (state IN ('healthy','frozen','integrity_error'))"
  ]) assert.ok(schemaV2MigrationSql.includes(fragment), fragment);
});

test('schema 9 expands capacity transactionally without rewriting encrypted records', async () => {
  assert.deepEqual(await schemaStatus(new MigrationClient({version:8,checksum:schemaV8Checksum})),{state:'migration-required',version:8});
  for (const dryRun of [true,false]) {
    const client=new MigrationClient({version:8,checksum:schemaV8Checksum});
    assert.deepEqual(await migrateSchema8To9(client,{dryRun}),{from:8,to:9,dryRun});
    assert.ok(client.calls.some(call=>call.sql===schemaV9MigrationSql));
    assert.equal(client.calls.at(-2).parameters[0],schemaV9Checksum);
    assert.equal(client.calls.at(-1).sql,dryRun?'ROLLBACK':'COMMIT');
  }
  assert.match(schemaV9MigrationSql,/13710/);assert.match(schemaV9MigrationSql,/822/);
  assert.doesNotMatch(schemaV9MigrationSql,/DELETE FROM|TRUNCATE|UPDATE vaults\.private_/);
  await assert.rejects(migrateSchema8To9(new MigrationClient({version:8,checksum:'0'.repeat(64)})),/migration refused/);
});

test('schema 10 preserves data and adds isolated request budgets',async()=>{for(const dryRun of [true,false]){const c=new MigrationClient({version:9,checksum:schemaV9Checksum});assert.deepEqual(await migrateSchema9To10(c,{dryRun}),{from:9,to:10,dryRun});assert.ok(c.calls.some(x=>x.sql===schemaV10MigrationSql));assert.equal(c.calls.at(-2).parameters[0],schemaV10Checksum);assert.equal(c.calls.at(-1).sql,dryRun?'ROLLBACK':'COMMIT')}await assert.rejects(migrateSchema9To10(new MigrationClient({version:9,checksum:'0'.repeat(64)})),/migration refused/)});
