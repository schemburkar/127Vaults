#![doc = "Versioned protocol-domain types shared by server and clients."]

/// Protocol versions are explicit so incompatible clients fail closed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProtocolVersion(pub u16);

pub const INITIAL_PROTOCOL_VERSION: ProtocolVersion = ProtocolVersion(1);

/// Protocol versions accepted by this candidate implementation.
pub const CANDIDATE_PROTOCOL_VERSIONS: &[ProtocolVersion] = &[INITIAL_PROTOCOL_VERSION];

/// Returns the version only when it is explicitly present in the registry.
/// Unknown, zero, and future versions fail closed.
///
/// # Errors
/// Returns [`VersionError::Unsupported`] when `raw` is not registered.
pub fn require_candidate_protocol_version(raw: u16) -> Result<ProtocolVersion, VersionError> {
    let version = ProtocolVersion(raw);
    CANDIDATE_PROTOCOL_VERSIONS
        .contains(&version)
        .then_some(version)
        .ok_or(VersionError::Unsupported)
}

/// Bounded failure for protocol-version admission.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VersionError {
    /// The peer supplied a version absent from the explicit registry.
    Unsupported,
}

pub mod signed_sync {
    #![allow(clippy::missing_errors_doc)]
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    use serde_json::{Map, Value};
    use sha2::{Digest, Sha256};

    pub const GENESIS_HASH: &str =
        "0000000000000000000000000000000000000000000000000000000000000000";

    fn canonical(value: &Value, out: &mut String) -> Result<(), &'static str> {
        match value {
            Value::Null => out.push_str("null"),
            Value::Bool(v) => out.push_str(if *v { "true" } else { "false" }),
            Value::Number(v) if v.as_i64().is_some() || v.as_u64().is_some() => {
                out.push_str(&v.to_string());
            }
            Value::String(v) => {
                out.push_str(&serde_json::to_string(v).map_err(|_| "invalid signed JSON")?);
            }
            Value::Array(values) => {
                out.push('[');
                for (i, v) in values.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    canonical(v, out)?;
                }
                out.push(']');
            }
            Value::Object(values) => {
                out.push('{');
                let mut keys: Vec<_> = values.keys().collect();
                keys.sort();
                for (i, key) in keys.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&serde_json::to_string(key).map_err(|_| "invalid signed JSON")?);
                    out.push(':');
                    canonical(&values[*key], out)?;
                }
                out.push('}');
            }
            Value::Number(_) => return Err("invalid signed JSON"),
        }
        Ok(())
    }

    pub fn canonical_bytes(value: &Value) -> Result<Vec<u8>, &'static str> {
        let mut encoded = String::new();
        canonical(value, &mut encoded)?;
        Ok(encoded.into_bytes())
    }

    fn body(value: &Value, fields: &[&str]) -> Result<Value, &'static str> {
        let source = value.as_object().ok_or("invalid signed object")?;
        let mut result = Map::new();
        for field in fields {
            result.insert(
                (*field).to_owned(),
                source.get(*field).ok_or("missing signed field")?.clone(),
            );
        }
        Ok(Value::Object(result))
    }

    fn verify(value: &Value, fields: &[&str], public_key: &[u8; 32]) -> Result<(), &'static str> {
        let mut encoded = String::new();
        canonical(&body(value, fields)?, &mut encoded)?;
        let signature = URL_SAFE_NO_PAD
            .decode(value["signature"].as_str().ok_or("invalid signature")?)
            .map_err(|_| "invalid signature")?;
        let signature = Signature::from_slice(&signature).map_err(|_| "invalid signature")?;
        VerifyingKey::from_bytes(public_key)
            .map_err(|_| "invalid public key")?
            .verify(encoded.as_bytes(), &signature)
            .map_err(|_| "signature verification failed")
    }

    fn verify_pq(
        value: &Value,
        fields: &[&str],
        purpose: vaults_crypto::pqc::Purpose,
    ) -> Result<(), &'static str> {
        if value["protocolVersion"] == 1 {
            if value.get("pqPublicKey").is_some() || value.get("pqSignature").is_some() {
                return Err("unexpected PQ fields");
            }
            return Ok(());
        }
        let public = value["pqPublicKey"]
            .as_str()
            .filter(|s| s.len() == 2603)
            .ok_or("invalid PQ public key")?;
        let signature = value["pqSignature"]
            .as_str()
            .filter(|s| s.len() == 4412)
            .ok_or("invalid PQ signature")?;
        let public = URL_SAFE_NO_PAD
            .decode(public)
            .map_err(|_| "invalid PQ public key")?;
        let signature = URL_SAFE_NO_PAD
            .decode(signature)
            .map_err(|_| "invalid PQ signature")?;
        vaults_crypto::pqc::verify(
            &public,
            purpose,
            &canonical_bytes(&body(value, fields)?)?,
            &signature,
        )
        .map_err(|_| "PQ signature verification failed")
    }

    pub fn verify_pqc_trust_chain<S: std::hash::BuildHasher>(
        entries: &[Value],
        public_key: &[u8; 32],
        tenant: &str,
        device: &str,
        known: &std::collections::HashMap<(String, u64), String, S>,
    ) -> Result<std::collections::HashMap<(String, u64), String>, &'static str> {
        if entries.len() > 64 {
            return Err("PQ trust chain too large");
        }
        let mut pins = std::collections::HashMap::new();
        for entry in entries {
            let generation = entry["generation"]
                .as_u64()
                .filter(|n| (1..=64).contains(n))
                .ok_or("invalid PQ generation")?;
            let index = (device.to_owned(), generation);
            let public = entry["publicKey"]
                .as_str()
                .filter(|s| s.len() == 2603)
                .ok_or("invalid PQ public key")?;
            if pins.contains_key(&index) || known.get(&index).is_some_and(|key| key != public) {
                return Err("PQ trust pin changed");
            }
            let certificate = &entry["certificate"];
            if certificate.is_null() {
                if !known.contains_key(&index) {
                    return Err("PQ trust anchor required");
                }
                pins.insert(index, public.to_owned());
                continue;
            }
            let binding = &certificate["binding"];
            if binding.as_object().is_none_or(|b| b.len() != 11)
                || binding["protocolVersion"] != 1
                || binding["purpose"] != "device-pqc-enrollment"
                || binding["tenantId"] != tenant
                || binding["deviceId"] != device
                || binding["generation"] != generation
                || binding["publicKey"] != public
                || binding["credentialEpoch"].as_u64().is_none_or(|n| n == 0)
                || binding["accountId"].as_str().is_none_or(|s| s.len() != 36)
                || binding["expiresAt"].as_str().is_none_or(|s| s.len() != 24)
                || binding["challengeId"]
                    .as_str()
                    .is_none_or(|s| s.len() != 43)
            {
                return Err("invalid PQ certificate binding");
            }
            let message = canonical_bytes(binding)?;
            let decode = |value: &Value, len: usize| -> Result<Vec<u8>, &'static str> {
                let s = value
                    .as_str()
                    .filter(|s| s.len() == (len * 4).div_ceil(3))
                    .ok_or("invalid certificate encoding")?;
                let bytes = URL_SAFE_NO_PAD
                    .decode(s)
                    .map_err(|_| "invalid certificate encoding")?;
                if bytes.len() != len {
                    return Err("invalid certificate encoding");
                }
                Ok(bytes)
            };
            let signature = Signature::from_slice(&decode(&certificate["signature"], 64)?)
                .map_err(|_| "invalid certificate signature")?;
            VerifyingKey::from_bytes(public_key)
                .map_err(|_| "invalid Ed25519 key")?
                .verify(&message, &signature)
                .map_err(|_| "invalid certificate signature")?;
            vaults_crypto::pqc::verify(
                &decode(&entry["publicKey"], 1952)?,
                vaults_crypto::pqc::Purpose::TrustTransition,
                &message,
                &decode(&certificate["pqSignature"], 3309)?,
            )
            .map_err(|_| "invalid PQ certificate signature")?;
            if generation == 1 {
                if !known.contains_key(&index) {
                    return Err("PQ trust anchor required");
                }
                if !binding["currentPublicKey"].is_null()
                    || certificate.get("previousPqSignature").is_some()
                {
                    return Err("invalid initial PQ certificate");
                }
            } else {
                let previous_index = (device.to_owned(), generation - 1);
                let prior = pins
                    .get(&previous_index)
                    .or_else(|| known.get(&previous_index))
                    .ok_or("PQ predecessor missing")?;
                if binding["currentPublicKey"] != *prior {
                    return Err("PQ predecessor changed");
                }
                vaults_crypto::pqc::verify(
                    &decode(&binding["currentPublicKey"], 1952)?,
                    vaults_crypto::pqc::Purpose::TrustTransition,
                    &message,
                    &decode(&certificate["previousPqSignature"], 3309)?,
                )
                .map_err(|_| "invalid PQ predecessor signature")?;
            }
            pins.insert(index, public.to_owned());
        }
        Ok(pins)
    }

    pub fn checkpoint_hash(value: &Value) -> Result<String, &'static str> {
        let mut signed = body(
            value,
            &[
                "protocolVersion",
                "tenantId",
                "vaultId",
                "epoch",
                "cursor",
                "previousCheckpointHash",
                "operationHeadHash",
                "signature",
            ],
        )?;
        if value["protocolVersion"] == 2 {
            for field in ["pqPublicKey", "pqSignature"] {
                signed[field] = value
                    .get(field)
                    .ok_or("missing PQ checkpoint field")?
                    .clone();
            }
        }
        let mut encoded = String::new();
        canonical(&signed, &mut encoded)?;
        Ok(hex::encode(Sha256::digest(encoded.as_bytes())))
    }

    pub fn verify_checkpoint(
        value: &Value,
        public_key: &[u8; 32],
        tenant: &str,
        vault: &str,
        epoch: u64,
        previous: Option<&Value>,
    ) -> Result<(), &'static str> {
        if !matches!(value["protocolVersion"].as_u64(), Some(1 | 2))
            || value["tenantId"] != tenant
            || value["vaultId"] != vault
            || value["epoch"] != epoch
        {
            return Err("checkpoint scope mismatch");
        }
        let cursor = value["cursor"]
            .as_u64()
            .ok_or("invalid checkpoint cursor")?;
        let expected_previous = previous
            .map(checkpoint_hash)
            .transpose()?
            .unwrap_or_else(|| GENESIS_HASH.to_owned());
        if value["previousCheckpointHash"] != expected_previous {
            return Err("checkpoint fork detected");
        }
        if previous
            .and_then(|v| v["cursor"].as_u64())
            .is_some_and(|old| cursor < old)
        {
            return Err("checkpoint rollback detected");
        }
        if let Some(pin) = previous.and_then(|v| v.get("pqPublicKey"))
            && value.get("pqPublicKey") != Some(pin)
        {
            return Err("PQ checkpoint key changed");
        }
        verify_checkpoint_signature(value, public_key, tenant, vault, epoch)
    }

    fn checkpoint_signature(value: &Value, public_key: &[u8; 32]) -> Result<(), &'static str> {
        let mut fields = vec![
            "protocolVersion",
            "tenantId",
            "vaultId",
            "epoch",
            "cursor",
            "previousCheckpointHash",
            "operationHeadHash",
        ];
        if value["protocolVersion"] == 2 {
            fields.push("pqPublicKey");
        }
        verify(value, &fields, public_key)?;
        verify_pq(value, &fields, vaults_crypto::pqc::Purpose::SyncCheckpoint)
    }

    pub fn verify_checkpoint_signature(
        value: &Value,
        public_key: &[u8; 32],
        tenant: &str,
        vault: &str,
        epoch: u64,
    ) -> Result<(), &'static str> {
        if !matches!(value["protocolVersion"].as_u64(), Some(1 | 2))
            || value["tenantId"] != tenant
            || value["vaultId"] != vault
            || value["epoch"] != epoch
            || value["cursor"].as_u64().is_none()
        {
            return Err("checkpoint scope mismatch");
        }
        checkpoint_signature(value, public_key)
    }

    pub fn verify_operation(
        value: &Value,
        public_key: &[u8; 32],
        tenant: &str,
        vault: &str,
        epoch: u64,
    ) -> Result<(), &'static str> {
        if !matches!(value["protocolVersion"].as_u64(), Some(1 | 2))
            || value["tenantId"] != tenant
            || value["vaultId"] != vault
            || value["epoch"] != epoch
        {
            return Err("operation scope mismatch");
        }
        let mut fields = vec![
            "protocolVersion",
            "tenantId",
            "vaultId",
            "deviceId",
            "epoch",
            "causalBase",
            "previousDeviceOpId",
            "kind",
            "itemId",
            "payloadHash",
        ];
        if value.get("clientTime").is_some() {
            fields.push("clientTime");
        }
        if value["protocolVersion"] == 2 {
            if value["pqGeneration"].as_u64().is_none_or(|n| n == 0) {
                return Err("invalid PQ generation");
            }
            fields.extend(["pqPublicKey", "pqGeneration"]);
        }
        let unsigned = body(value, &fields)?;
        let mut encoded = String::new();
        canonical(&unsigned, &mut encoded)?;
        if hex::encode(Sha256::digest(encoded.as_bytes()))
            != value["opId"].as_str().ok_or("invalid operation ID")?
        {
            return Err("operation ID verification failed");
        }
        fields.push("opId");
        verify(value, &fields, public_key)?;
        verify_pq(value, &fields, vaults_crypto::pqc::Purpose::SyncOperation)
    }

    pub fn next_operation_head(previous: &str, operation: &Value) -> Result<String, &'static str> {
        if previous.len() != 64 || !previous.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("invalid operation head");
        }
        let value = serde_json::json!({"previousHead":previous,"opId":operation["opId"],"signature":operation["signature"]});
        let mut encoded = String::new();
        canonical(&value, &mut encoded)?;
        Ok(hex::encode(Sha256::digest(encoded.as_bytes())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;
    use sha2::{Digest, Sha256};

    #[test]
    fn unknown_versions_fail_closed() {
        assert_eq!(
            require_candidate_protocol_version(1),
            Ok(ProtocolVersion(1))
        );
        assert_eq!(
            require_candidate_protocol_version(0),
            Err(VersionError::Unsupported)
        );
        assert_eq!(
            require_candidate_protocol_version(2),
            Err(VersionError::Unsupported)
        );
        assert_eq!(
            require_candidate_protocol_version(u16::MAX),
            Err(VersionError::Unsupported)
        );
    }

    #[test]
    fn signed_operation_and_checkpoint_tampering_fail_closed() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let mut operation = json!({"protocolVersion":1,"tenantId":"tenant","vaultId":"vault","deviceId":"device","epoch":1,"causalBase":0,"previousDeviceOpId":null,"kind":"item.create","itemId":"item","payloadHash":"11".repeat(32)});
        let op_id = hex::encode(Sha256::digest(
            signed_sync::canonical_bytes(&operation).unwrap(),
        ));
        operation["opId"] = json!(op_id);
        operation["signature"] = json!(
            URL_SAFE_NO_PAD.encode(
                key.sign(&signed_sync::canonical_bytes(&operation).unwrap())
                    .to_bytes()
            )
        );
        assert!(
            signed_sync::verify_operation(
                &operation,
                &key.verifying_key().to_bytes(),
                "tenant",
                "vault",
                1
            )
            .is_ok()
        );
        operation["payloadHash"] = json!("22".repeat(32));
        assert!(
            signed_sync::verify_operation(
                &operation,
                &key.verifying_key().to_bytes(),
                "tenant",
                "vault",
                1
            )
            .is_err()
        );
    }
}

#[cfg(test)]
mod pqc_trust_tests;
