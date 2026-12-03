-- PQ signing evidence is additive; legacy ciphertext and history stay unchanged.
ALTER TABLE vaults.schema_version DROP CONSTRAINT schema_version_version_check;
ALTER TABLE vaults.schema_version ADD CONSTRAINT schema_version_version_check CHECK(version BETWEEN 1 AND 12);
CREATE TABLE vaults.device_pqc_key_history (
 tenant_id uuid NOT NULL, device_id uuid NOT NULL, generation bigint NOT NULL CHECK(generation>0),
 public_key bytea NOT NULL CHECK(octet_length(public_key)=1952),
 certificate jsonb CHECK(certificate IS NULL OR octet_length(certificate::text)<=18000),
 PRIMARY KEY(tenant_id,device_id,generation),
 FOREIGN KEY(tenant_id,device_id) REFERENCES vaults.devices(tenant_id,id)
);
INSERT INTO vaults.device_pqc_key_history(tenant_id,device_id,generation,public_key)
 SELECT tenant_id,device_id,generation,public_key FROM vaults.device_pqc_keys;
ALTER TABLE vaults.sync_operations ADD COLUMN pq_public_key bytea CHECK(pq_public_key IS NULL OR octet_length(pq_public_key)=1952);
ALTER TABLE vaults.sync_operations ADD COLUMN pq_signature bytea CHECK(pq_signature IS NULL OR octet_length(pq_signature)=3309);
ALTER TABLE vaults.sync_operations ADD COLUMN pq_generation bigint;
ALTER TABLE vaults.sync_operations DROP CONSTRAINT sync_operations_protocol_version_check;
ALTER TABLE vaults.sync_operations ADD CHECK(protocol_version IN (1,2));
ALTER TABLE vaults.sync_checkpoints DROP CONSTRAINT sync_checkpoints_protocol_version_check;
ALTER TABLE vaults.sync_checkpoints ADD CHECK(protocol_version IN (1,2));
ALTER TABLE vaults.sync_operations ADD CHECK((pq_signature IS NULL AND pq_public_key IS NULL AND pq_generation IS NULL)
 OR (pq_signature IS NOT NULL AND pq_public_key IS NOT NULL AND pq_generation IS NOT NULL AND pq_generation>0));
ALTER TABLE vaults.sync_operations ADD CHECK((protocol_version=1 AND pq_public_key IS NULL) OR (protocol_version=2 AND pq_public_key IS NOT NULL));
ALTER TABLE vaults.sync_checkpoints ADD COLUMN pq_public_key bytea CHECK(pq_public_key IS NULL OR octet_length(pq_public_key)=1952);
ALTER TABLE vaults.sync_checkpoints ADD COLUMN pq_signature bytea CHECK(pq_signature IS NULL OR octet_length(pq_signature)=3309);
ALTER TABLE vaults.sync_checkpoints ADD CHECK((pq_public_key IS NULL)=(pq_signature IS NULL));
ALTER TABLE vaults.sync_checkpoints ADD CHECK((protocol_version=1 AND pq_public_key IS NULL) OR (protocol_version=2 AND pq_public_key IS NOT NULL));
ALTER TABLE vaults.device_enrollment_requests ADD COLUMN pq_approval_signature bytea CHECK(pq_approval_signature IS NULL OR octet_length(pq_approval_signature)=3309);
ALTER TABLE vaults.device_enrollment_requests ADD COLUMN approver_pq_public_key bytea CHECK(approver_pq_public_key IS NULL OR octet_length(approver_pq_public_key)=1952);
