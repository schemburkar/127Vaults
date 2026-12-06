//! Fresh-key certificate round trips; scope identifiers are public fixtures.
use crate::signed_sync::{canonical_bytes, verify_pqc_trust_chain};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{Value, json};
use std::collections::HashMap;
use vaults_crypto::{ecf1::Core, pqc::Purpose};

#[test]
fn native_peer_certificates_require_both_successor_and_predecessor_proofs() {
    let mut seed = [0; 32];
    let mut password = [0; 32];
    let mut secret = [0; 32];
    getrandom::fill(&mut seed).unwrap();
    getrandom::fill(&mut password).unwrap();
    getrandom::fill(&mut secret).unwrap();
    let ed = SigningKey::from_bytes(&seed);
    seed.fill(0);
    let tenant = "01010101-0101-4101-8101-010101010101";
    let device_id = "03030303-0303-4303-8303-030303030303";
    let mut template = [0; 77];
    template[0] = 1;
    template[1..17].fill(1);
    template[17..33].fill(2);
    for offset in [1, 17] {
        template[offset + 6] = (template[offset + 6] & 15) | 64;
        template[offset + 8] = (template[offset + 8] & 63) | 128;
    }
    template[68] = 1;
    template[76] = 1;
    let mut device = [3; 16];
    device[6] = 0x43;
    device[8] = 0x83;
    let mut core = Core::new();
    let root = core
        .create_root(&template, &password, &secret)
        .unwrap()
        .handle
        .unwrap();
    password.fill(0);
    secret.fill(0);
    let first = core.create_device_signer(root, &device).unwrap();
    let second = core.create_device_signer(root, &device).unwrap();
    let keys = [first, second];
    let mut entries = Vec::new();
    for (index, key) in keys.iter().enumerate() {
        let mut challenge = [0; 32];
        getrandom::fill(&mut challenge).unwrap();
        let public = URL_SAFE_NO_PAD.encode(&key.public_key);
        let binding = json!({"protocolVersion":1,"purpose":"device-pqc-enrollment","tenantId":tenant,
            "accountId":"02020202-0202-4202-8202-020202020202","deviceId":device_id,"credentialEpoch":1,
            "generation":index+1,"currentPublicKey":if index==0 {None}else{Some(URL_SAFE_NO_PAD.encode(&keys[index-1].public_key))},
            "publicKey":public,"challengeId":URL_SAFE_NO_PAD.encode(challenge),"expiresAt":"2026-12-04T00:00:00.000Z"});
        let message = canonical_bytes(&binding).unwrap();
        let mut certificate = json!({"binding":binding,"signature":URL_SAFE_NO_PAD.encode(ed.sign(&message).to_bytes()),
            "pqSignature":URL_SAFE_NO_PAD.encode(core.sign_device(key.handle,Purpose::TrustTransition,&message).unwrap())});
        if index > 0 {
            certificate["previousPqSignature"] = json!(
                URL_SAFE_NO_PAD.encode(
                    core.sign_device(keys[index - 1].handle, Purpose::TrustTransition, &message)
                        .unwrap()
                )
            );
        }
        entries.push(json!({"generation":index+1,"publicKey":public,"certificate":certificate}));
    }
    let public = ed.verifying_key().to_bytes();
    assert!(verify_pqc_trust_chain(&entries, &public, tenant, device_id, &HashMap::new()).is_err());
    let known = HashMap::from([(
        (device_id.to_owned(), 1),
        entries[0]["publicKey"].as_str().unwrap().to_owned(),
    )]);
    let pins = verify_pqc_trust_chain(&entries, &public, tenant, device_id, &known).unwrap();
    assert_eq!(pins.len(), 2);
    let mut changed = entries.clone();
    changed[1]["certificate"]["previousPqSignature"] =
        entries[0]["certificate"]["pqSignature"].clone();
    assert!(verify_pqc_trust_chain(&changed, &public, tenant, device_id, &known).is_err());
    assert!(
        verify_pqc_trust_chain(&entries[1..], &public, tenant, device_id, &HashMap::new()).is_err()
    );
    changed = entries.clone();
    changed[0]["certificate"] = Value::Null;
    assert!(verify_pqc_trust_chain(&changed, &public, tenant, device_id, &HashMap::new()).is_err());
    let anchor = HashMap::from([(
        (device_id.to_owned(), 1),
        entries[0]["publicKey"].as_str().unwrap().to_owned(),
    )]);
    assert_eq!(
        verify_pqc_trust_chain(&changed, &public, tenant, device_id, &anchor).unwrap(),
        pins
    );
    core.lock();
}
