import { schemaChecksum, schemaV1Checksum, schemaV2Checksum, schemaV3Checksum, schemaV4Checksum, schemaV5Checksum, schemaV6Checksum, schemaV2MigrationSql, schemaV3MigrationSql, schemaV4MigrationSql, schemaV5MigrationSql, schemaV6MigrationSql, schemaV7MigrationSql, schemaV7Checksum, schemaV8MigrationSql, schemaV8Checksum, schemaV9MigrationSql, schemaV9Checksum, schemaV10MigrationSql, schemaV10Checksum, schemaV11MigrationSql, schemaV11Checksum, schemaV12MigrationSql } from './schema.mjs';

const MANIFEST_ERROR = 'Unknown or changed schema; migration refused.';
const countsSql = `SELECT
  (SELECT count(*)::bigint FROM vaults.accounts) accounts,
  (SELECT count(*)::bigint FROM vaults.devices) devices,
  (SELECT count(*)::bigint FROM vaults.sessions) sessions,
  (SELECT count(*)::bigint FROM vaults.private_vaults) vaults,
  (SELECT count(*)::bigint FROM vaults.private_items) items`;

export async function schemaStatus(client) {
  const installed = (await client.query("SELECT to_regclass('vaults.schema_version') AS relation")).rows[0]?.relation;
  if (!installed) return { state: 'uninitialized' };
  const result = await client.query('SELECT version, checksum FROM vaults.schema_version');
  if (result.rowCount !== 1) return { state: 'unknown' };
  const { version, checksum } = result.rows[0];
  if (Number(version) === 1 && checksum === schemaV1Checksum) return { state: 'migration-required', version: 1 };
  if (Number(version) === 2 && checksum === schemaV2Checksum) return { state: 'migration-required', version: 2 };
  if (Number(version) === 3 && checksum === schemaV3Checksum) return { state: 'migration-required', version: 3 };
  if (Number(version) === 4 && checksum === schemaV4Checksum) return { state: 'migration-required', version: 4 };
  if (Number(version) === 5 && checksum === schemaV5Checksum) return { state: 'migration-required', version: 5 };
  if (Number(version) === 6 && checksum === schemaV6Checksum) return { state: 'migration-required', version: 6 };
  if (Number(version) === 7 && checksum === schemaV7Checksum) return { state: 'migration-required', version: 7 };
  if (Number(version) === 8 && checksum === schemaV8Checksum) return { state: 'migration-required', version: 8 };
  if (Number(version) === 9 && checksum === schemaV9Checksum) return { state: 'migration-required', version: 9 };
  if (Number(version) === 10 && checksum === schemaV10Checksum) return { state: 'migration-required', version: 10 };
  if (Number(version) === 11 && checksum === schemaV11Checksum) return { state: 'migration-required', version: 11 };
  if (Number(version) === 12 && checksum === schemaChecksum) return { state: 'current', version: 12 };
  return { state: 'unknown', version: Number(version) };
}

async function validateV2(client, before) {
  const after = (await client.query(countsSql)).rows[0];
  for (const name of ['accounts','devices','sessions','vaults','items']) {
    if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
  }
  const invalid = await client.query(`SELECT
    (SELECT count(*) FROM vaults.devices WHERE credential_epoch_seen IS NULL OR active <> (lifecycle_status='active')) +
    (SELECT count(*) FROM vaults.sessions s LEFT JOIN vaults.devices d
      ON (d.tenant_id=s.tenant_id AND d.account_id=s.account_id AND d.id=s.device_id) WHERE d.id IS NULL) AS count`);
  if (Number(invalid.rows[0].count) !== 0) throw new Error('Schema migration invariant validation failed.');
}

export async function migrateSchema1To2(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 1 || manifest.rows[0].checksum !== schemaV1Checksum) {
      throw new Error(MANIFEST_ERROR);
    }
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV2MigrationSql);
    await validateV2(client, before);
    // Manifest is deliberately the final write in the migration transaction.
    await client.query('UPDATE vaults.schema_version SET version=2, checksum=$1 WHERE singleton=true', [schemaV2Checksum]);
    if (dryRun) await client.query('ROLLBACK');
    else await client.query('COMMIT');
    return { from: 1, to: 2, dryRun };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function migrateSchema2To3(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 2 || manifest.rows[0].checksum !== schemaV2Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV3MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=3, checksum=$1 WHERE singleton=true', [schemaV3Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 2, to: 3, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export async function migrateSchema3To4(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 3 || manifest.rows[0].checksum !== schemaV3Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV4MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=4, checksum=$1 WHERE singleton=true', [schemaV4Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 3, to: 4, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export async function migrateSchema4To5(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 4 || manifest.rows[0].checksum !== schemaV4Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV5MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=5, checksum=$1 WHERE singleton=true', [schemaV5Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 4, to: 5, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export async function migrateSchema5To6(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 5 || manifest.rows[0].checksum !== schemaV5Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV6MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=6, checksum=$1 WHERE singleton=true', [schemaV6Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 5, to: 6, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export async function migrateSchema6To7(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 6 || manifest.rows[0].checksum !== schemaV6Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV7MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    const owners = await client.query(`SELECT count(*)::int invalid FROM vaults.installation i WHERE EXISTS(
      SELECT 1 FROM vaults.accounts WHERE tenant_id=i.id) AND NOT EXISTS(
      SELECT 1 FROM vaults.accounts WHERE tenant_id=i.id AND server_role='owner' AND enrollment_state='active' AND suspended_at IS NULL)`);
    if (Number(owners.rows[0]?.invalid) !== 0) throw new Error('Schema migration invariant validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=7, checksum=$1 WHERE singleton=true', [schemaV7Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 6, to: 7, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export async function migrateSchema7To8(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 7 || manifest.rows[0].checksum !== schemaV7Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV8MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=8, checksum=$1 WHERE singleton=true', [schemaV8Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 7, to: 8, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}
export async function migrateSchema8To9(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 8 || manifest.rows[0].checksum !== schemaV8Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV9MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=9, checksum=$1 WHERE singleton=true', [schemaV9Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 8, to: 9, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}


export async function migrateSchema9To10(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 9 || manifest.rows[0].checksum !== schemaV9Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV10MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=10, checksum=$1 WHERE singleton=true', [schemaV10Checksum]);
    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    return { from: 9, to: 10, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export async function migrateSchema10To11(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(127, 1)');
    const manifest = await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if (manifest.rowCount !== 1 || Number(manifest.rows[0].version) !== 10 || manifest.rows[0].checksum !== schemaV10Checksum) throw new Error(MANIFEST_ERROR);
    const before = (await client.query(countsSql)).rows[0];
    await client.query(schemaV11MigrationSql);
    const after = (await client.query(countsSql)).rows[0];
    for (const name of ['accounts','devices','sessions','vaults','items']) if (String(after[name]) !== String(before[name])) throw new Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=11, checksum=$1 WHERE singleton=true', [schemaV11Checksum]);
    if (dryRun) await client.query('ROLLBACK'); else await client.query('COMMIT');
    return { from: 10, to: 11, dryRun };
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

export { MANIFEST_ERROR };
export async function migrateSchema11To12(client, { dryRun = false } = {}) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query('SELECT pg_advisory_xact_lock(127,1)');
    const manifest=await client.query('SELECT version, checksum FROM vaults.schema_version FOR UPDATE');
    if(manifest.rowCount!==1||Number(manifest.rows[0].version)!==11||manifest.rows[0].checksum!==schemaV11Checksum)throw Error(MANIFEST_ERROR);
    const before=(await client.query(countsSql)).rows[0];
    await client.query(schemaV12MigrationSql);
    const after=(await client.query(countsSql)).rows[0];
    for(const name of ['accounts','devices','sessions','vaults','items'])if(String(before[name])!==String(after[name]))throw Error('Schema migration row-count validation failed.');
    await client.query('UPDATE vaults.schema_version SET version=12, checksum=$1 WHERE singleton=true',[schemaChecksum]);
    await client.query(dryRun?'ROLLBACK':'COMMIT');return{from:11,to:12,dryRun};
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error}
}
