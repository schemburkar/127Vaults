-- Additive, opt-in device PQ signatures. Existing classical identities are preserved.
ALTER TABLE vaults.schema_version DROP CONSTRAINT schema_version_version_check;
ALTER TABLE vaults.schema_version ADD CONSTRAINT schema_version_version_check CHECK (version BETWEEN 1 AND 11);
CREATE TABLE vaults.device_pqc_keys (
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  public_key bytea NOT NULL CHECK (octet_length(public_key)=1952),
  generation bigint NOT NULL CHECK (generation>0),
  enrolled_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,device_id),
  FOREIGN KEY (tenant_id,device_id) REFERENCES vaults.devices(tenant_id,id)
);
CREATE TABLE vaults.device_pqc_challenges (
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  challenge bytea NOT NULL CHECK (octet_length(challenge)=32),
  binding jsonb NOT NULL CHECK (octet_length(binding::text)<=8192),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (tenant_id,challenge),
  FOREIGN KEY (tenant_id,device_id) REFERENCES vaults.devices(tenant_id,id)
);
CREATE INDEX device_pqc_challenges_expiry ON vaults.device_pqc_challenges(expires_at);
ALTER TABLE vaults.sessions ADD COLUMN pqc_authenticated boolean NOT NULL DEFAULT false;
