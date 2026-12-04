CREATE TABLE site_pqc_keys (
 id TEXT PRIMARY KEY, account TEXT NOT NULL, payload TEXT NOT NULL,
 created_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE INDEX site_pqc_keys_account ON site_pqc_keys(account,revoked_at);
CREATE TABLE site_pqc_recovery (account TEXT PRIMARY KEY,digest TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE site_pqc_challenges (id TEXT PRIMARY KEY,account TEXT NOT NULL,session TEXT NOT NULL,browser TEXT NOT NULL,payload TEXT NOT NULL,expires_at INTEGER NOT NULL);
CREATE INDEX site_pqc_challenges_expiry ON site_pqc_challenges(expires_at);
