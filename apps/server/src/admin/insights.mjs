export async function readInsights(pool, checkedAt) {
  const { rows: [insights] } = await pool.query(`
    WITH bounds AS (
      SELECT date_trunc('day', $1::timestamptz AT TIME ZONE 'UTC') AS end_day
    ), days AS (
      SELECT day FROM bounds, generate_series(end_day - interval '14 days', end_day - interval '1 day', interval '1 day') day
    ), account_activity AS (
      SELECT date_trunc('day', created_at AT TIME ZONE 'UTC') AS day, count(*)::int AS new_accounts
      FROM vaults.accounts, bounds
      WHERE created_at >= ((end_day - interval '14 days') AT TIME ZONE 'UTC') AND created_at < (end_day AT TIME ZONE 'UTC')
      GROUP BY 1
    ), device_activity AS (
      SELECT date_trunc('day', created_at AT TIME ZONE 'UTC') AS day, count(*)::int AS new_devices
      FROM vaults.devices, bounds
      WHERE created_at >= ((end_day - interval '14 days') AT TIME ZONE 'UTC') AND created_at < (end_day AT TIME ZONE 'UTC')
      GROUP BY 1
    ), session_activity AS (
      SELECT date_trunc('day', created_at AT TIME ZONE 'UTC') AS day,
        count(DISTINCT (tenant_id, account_id))::int AS signing_in_accounts
      FROM vaults.sessions, bounds
      WHERE created_at >= ((end_day - interval '14 days') AT TIME ZONE 'UTC') AND created_at < (end_day AT TIME ZONE 'UTC')
      GROUP BY 1
    )
    SELECT $1::timestamptz AS "checkedAt",
      (SELECT json_agg(json_build_object('day', to_char(day, 'YYYY-MM-DD'),
        'accounts', coalesce(new_accounts, 0), 'devices', coalesce(new_devices, 0),
        'signingIn', coalesce(signing_in_accounts, 0)) ORDER BY day)
        FROM days LEFT JOIN account_activity USING (day) LEFT JOIN device_activity USING (day)
        LEFT JOIN session_activity USING (day)) AS activity,
      (SELECT json_build_object(
        'pending', count(*) FILTER (WHERE enrollment_state='pending' AND suspended_at IS NULL),
        'suspended', count(*) FILTER (WHERE suspended_at IS NOT NULL),
        'blocked', count(*) FILTER (WHERE f.admin_locked OR f.delayed_until > $1::timestamptz))
        FROM vaults.accounts a LEFT JOIN vaults.authentication_failures f ON f.tenant_id=a.tenant_id AND f.account_id=a.id) AS accounts,
      (SELECT json_build_object(
        'pending', count(*) FILTER (WHERE lifecycle_status='pending'),
        'rotationRequired', count(*) FILTER (WHERE lifecycle_status='active' AND credential_state='rotation_required'),
        'stale', count(*) FILTER (WHERE lifecycle_status='active' AND credential_state='stale'),
        'unknownProtection', count(*) FILTER (WHERE lifecycle_status='active' AND protection_class='unknown'))
        FROM vaults.devices) AS devices,
      (SELECT coalesce(sum(pg_total_relation_size(c.oid)), 0)::float8
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='vaults' AND c.relkind='r') AS "storageBytes"
  `, [checkedAt.toISOString()]);
  return insights;
}
