//! Public peer anchors acquired through an independent, human-verified channel.
use super::{Path, Session, URL_SAFE_NO_PAD, Value, json, pqc};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read as _, Write as _};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Anchor {
    version: u8,
    purpose: String,
    origin: String,
    tenant_id: String,
    device_id: String,
    public_key: String,
    pq_public_key: String,
    generation: u64,
}
impl Anchor {
    fn validate(&self, origin: &str, tenant: &str) -> Result<(), String> {
        let invalid = || "Invalid peer anchor".to_owned();
        let url = url::Url::parse(&self.origin).map_err(|_| invalid())?;
        if self.version != 1
            || self.purpose != "127Vaults-peer-anchor"
            || self.generation != 1
            || self.origin != origin
            || self.tenant_id != tenant
            || self.origin.len() > 255
            || url.scheme() != "https"
            || url.origin().ascii_serialization() != self.origin
        {
            return Err(invalid());
        }
        for id in [&self.tenant_id, &self.device_id] {
            if uuid::Uuid::parse_str(id)
                .map_err(|_| invalid())?
                .to_string()
                != *id
            {
                return Err(invalid());
            }
        }
        for (key, size) in [(&self.public_key, 32), (&self.pq_public_key, 1952)] {
            if key.len() != (size * 4_usize).div_ceil(3) {
                return Err(invalid());
            }
            let raw = URL_SAFE_NO_PAD.decode(key).map_err(|_| invalid())?;
            if raw.len() != size || URL_SAFE_NO_PAD.encode(raw) != *key {
                return Err(invalid());
            }
        }
        Ok(())
    }
    fn fingerprint(&self) -> Result<String, String> {
        let value = serde_json::to_value(self).map_err(|_| "Peer encoding failed")?;
        Ok(hex::encode(Sha256::digest(
            vaults_protocol::signed_sync::canonical_bytes(&value).map_err(str::to_owned)?,
        )))
    }
}
fn location(directory: &Path) -> Result<std::path::PathBuf, String> {
    let file = directory.join("peer-trust.json");
    crate::namespace::validate_profile(&file)?;
    Ok(file)
}
pub(super) fn load(
    directory: &Path,
    origin: &str,
    tenant: &str,
) -> Result<HashMap<String, Anchor>, String> {
    let file = match std::fs::File::open(location(directory)?) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HashMap::new()),
        Err(_) => return Err("Peer trust unavailable".into()),
    };
    let mut bytes = Vec::new();
    file.take(3_000_001)
        .read_to_end(&mut bytes)
        .map_err(|_| "Peer trust read failed")?;
    if bytes.len() > 3_000_000 {
        return Err("Peer trust too large".into());
    }
    let anchors: HashMap<String, Anchor> =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid peer trust")?;
    if anchors.len() > 500 {
        return Err("Peer trust limit".into());
    }
    for (id, anchor) in &anchors {
        anchor.validate(origin, tenant)?;
        if id != &anchor.device_id {
            return Err("Invalid peer identity".into());
        }
    }
    Ok(anchors)
}
pub(super) fn pins(anchors: &HashMap<String, Anchor>) -> HashMap<(String, u64), String> {
    anchors
        .iter()
        .map(|(id, a)| ((id.clone(), 1), a.pq_public_key.clone()))
        .collect()
}
pub(super) fn verify_ed(
    anchors: &HashMap<String, Anchor>,
    device: &str,
    key: &str,
) -> Result<(), String> {
    if anchors.get(device).is_some_and(|a| a.public_key != key) {
        return Err("Peer device key changed; local replica was preserved".into());
    }
    Ok(())
}
impl Session {
    pub fn peer_export(&self) -> Result<Value, String> {
        let record = pqc::load(&self.profile_dir, &self.device_id)?
            .filter(pqc::confirmed)
            .ok_or("A confirmed PQ device is required")?;
        let anchor = Anchor {
            version: 1,
            purpose: "127Vaults-peer-anchor".into(),
            origin: self.origin.clone(),
            tenant_id: self.tenant_id.clone(),
            device_id: self.device_id.clone(),
            public_key: URL_SAFE_NO_PAD.encode(self.signing.verifying_key().to_bytes()),
            pq_public_key: pqc::public_key(&record).into(),
            generation: 1,
        };
        anchor.validate(&self.origin, &self.tenant_id)?;
        Ok(json!({"anchor":anchor,"fingerprint":anchor.fingerprint()?}))
    }
    pub fn peer_import(&self, value: Value, expected: &str) -> Result<Value, String> {
        if expected.len() != 64
            || !expected
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(
                "A full independently obtained lowercase SHA-256 fingerprint is required".into(),
            );
        }
        if serde_json::to_vec(&value)
            .map_err(|_| "Invalid peer anchor")?
            .len()
            > 6000
        {
            return Err("Peer anchor too large".into());
        }
        let anchor: Anchor = serde_json::from_value(value).map_err(|_| "Invalid peer anchor")?;
        anchor.validate(&self.origin, &self.tenant_id)?;
        if anchor.fingerprint()? != expected {
            return Err("Peer fingerprint mismatch".into());
        }
        if anchor.device_id == self.device_id {
            return Err("This device is already locally anchored".into());
        }
        let mut anchors = load(&self.profile_dir, &self.origin, &self.tenant_id)?;
        if anchors
            .get(&anchor.device_id)
            .is_some_and(|old| old != &anchor)
        {
            return Err("Peer anchor changed; existing trust was preserved".into());
        }
        if anchors.len() >= 500 && !anchors.contains_key(&anchor.device_id) {
            return Err("Peer trust limit".into());
        }
        let device = anchor.device_id.clone();
        anchors.insert(device.clone(), anchor);
        let bytes = serde_json::to_vec(&anchors).map_err(|_| "Peer encoding failed")?;
        let mut file = atomic_write_file::AtomicWriteFile::open(location(&self.profile_dir)?)
            .map_err(|_| "Peer trust storage unavailable")?;
        file.write_all(&bytes)
            .and_then(|()| file.commit())
            .map_err(|_| "Peer trust persistence failed")?;
        Ok(json!({"trusted":true,"deviceId":device,"fingerprint":expected}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fingerprint_public_vector_matches_browser_and_scope_is_mandatory() {
        // Dedicated public exact-byte vector; these bytes are not secret keys.
        let mut anchor = Anchor {
            version: 1,
            purpose: "127Vaults-peer-anchor".into(),
            origin: "https://vault.example.invalid".into(),
            tenant_id: "01010101-0101-4101-8101-010101010101".into(),
            device_id: "03030303-0303-4303-8303-030303030303".into(),
            public_key: URL_SAFE_NO_PAD.encode([3; 32]),
            pq_public_key: URL_SAFE_NO_PAD.encode([4; 1952]),
            generation: 1,
        };
        assert_eq!(
            anchor.fingerprint().unwrap(),
            "ee22639374aa6cb7583a2491bd18ac11048288fc09e7b04a129893a887b4c1a4"
        );
        anchor.validate(&anchor.origin, &anchor.tenant_id).unwrap();
        assert!(
            anchor
                .validate("https://wrong.invalid", &anchor.tenant_id)
                .is_err()
        );
        assert!(anchor.validate(&anchor.origin, "wrong").is_err());
        anchor.public_key.push('=');
        assert!(anchor.validate(&anchor.origin, &anchor.tenant_id).is_err());
    }
    #[test]
    fn verified_import_persists_without_replacing_a_changed_peer() {
        let mut session =
            crate::client::device_transport_tests::session("https://vault.example.invalid");
        std::fs::create_dir_all(&session.profile_dir).unwrap();
        let device = uuid::Uuid::new_v4();
        let made = session
            .core
            .create_device_signer(session.root, device.as_bytes())
            .unwrap();
        let mut seed = [0; 32];
        getrandom_seed(&mut seed);
        let ed = ed25519_dalek::SigningKey::from_bytes(&seed);
        seed.fill(0);
        let mut anchor = Anchor {
            version: 1,
            purpose: "127Vaults-peer-anchor".into(),
            origin: session.origin.clone(),
            tenant_id: session.tenant_id.clone(),
            device_id: device.to_string(),
            public_key: URL_SAFE_NO_PAD.encode(ed.verifying_key().to_bytes()),
            pq_public_key: URL_SAFE_NO_PAD.encode(made.public_key),
            generation: 1,
        };
        let value = serde_json::to_value(&anchor).unwrap();
        assert!(session.peer_import(value.clone(), &"0".repeat(64)).is_err());
        session
            .peer_import(value.clone(), &anchor.fingerprint().unwrap())
            .unwrap();
        session
            .peer_import(value, &anchor.fingerprint().unwrap())
            .unwrap();
        let original = std::fs::read(location(&session.profile_dir).unwrap()).unwrap();
        anchor.public_key = URL_SAFE_NO_PAD.encode(session.signing.verifying_key().to_bytes());
        assert!(
            session
                .peer_import(
                    serde_json::to_value(&anchor).unwrap(),
                    &anchor.fingerprint().unwrap()
                )
                .is_err()
        );
        assert_eq!(
            std::fs::read(location(&session.profile_dir).unwrap()).unwrap(),
            original
        );
        assert_eq!(
            pins(&load(&session.profile_dir, &session.origin, &session.tenant_id).unwrap()).len(),
            1
        );
        std::fs::remove_dir_all(&session.profile_dir).unwrap();
    }
    fn getrandom_seed(seed: &mut [u8; 32]) {
        use rand_core::RngCore as _;
        rand_core::OsRng.fill_bytes(seed);
    }
}
