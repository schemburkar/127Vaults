use super::{Core, KeyHandle, Path, Signer, SigningKey, URL_SAFE_NO_PAD, Value, json, post};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::io::{Read as _, Write as _};
use vaults_crypto::pqc::Purpose;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    version: u8,
    public_key: String,
    envelope: String,
    confirmed: bool,
}

pub(super) fn public_key(record: &Record) -> &str {
    &record.public_key
}

fn path(directory: &Path, device: &str) -> Result<std::path::PathBuf, String> {
    let id = uuid::Uuid::parse_str(device).map_err(|_| "Invalid device identity")?;
    let path = directory.join(format!("device-pqc-{id}.json"));
    crate::namespace::validate_profile(&path)?;
    Ok(path)
}

pub(super) fn load(directory: &Path, device: &str) -> Result<Option<Record>, String> {
    let file = match std::fs::File::open(path(directory, device)?) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Device protection record unavailable".into()),
    };
    let mut bytes = Vec::new();
    file.take(4097)
        .read_to_end(&mut bytes)
        .map_err(|_| "Device protection read failed")?;
    if bytes.len() > 4096 {
        return Err("Device protection record too large".into());
    }
    let record: Record =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid device protection record")?;
    if record.version != 1 {
        return Err("Unsupported device protection version".into());
    }
    Ok(Some(record))
}

fn save(directory: &Path, device: &str, record: &Record) -> Result<(), String> {
    let bytes = serde_json::to_vec(record).map_err(|_| "Device protection encoding failed")?;
    let mut file = atomic_write_file::AtomicWriteFile::open(path(directory, device)?)
        .map_err(|_| "Device protection storage unavailable")?;
    file.write_all(&bytes)
        .and_then(|()| file.commit())
        .map_err(|_| "Device protection persistence failed".into())
}

fn restore(
    core: &mut Core,
    root: KeyHandle,
    device: &str,
    record: &Record,
) -> Result<KeyHandle, String> {
    let id = uuid::Uuid::parse_str(device).map_err(|_| "Invalid device identity")?;
    let public = URL_SAFE_NO_PAD
        .decode(&record.public_key)
        .map_err(|_| "Invalid device protection key")?;
    let envelope = URL_SAFE_NO_PAD
        .decode(&record.envelope)
        .map_err(|_| "Invalid device protection envelope")?;
    core.open_device_signer(root, id.as_bytes(), &envelope, &public)
        .map_err(|_| "Device protection authentication failed".into())
}

pub(super) fn proof(
    core: &mut Core,
    root: KeyHandle,
    device: &str,
    record: &Record,
    message: &[u8],
) -> Result<String, String> {
    proof_for(
        core,
        root,
        device,
        record,
        Purpose::DeviceAuthentication,
        message,
    )
}

pub(super) fn proof_for(
    core: &mut Core,
    root: KeyHandle,
    device: &str,
    record: &Record,
    purpose: Purpose,
    message: &[u8],
) -> Result<String, String> {
    let signer = restore(core, root, device, record)?;
    let result = core
        .sign_device(signer, purpose, message)
        .map_err(|_| "Device authentication proof failed".to_owned());
    let _ = core.release(signer);
    result.map(|bytes| URL_SAFE_NO_PAD.encode(bytes))
}

fn bounded_json(response: reqwest::blocking::Response) -> Result<Value, String> {
    if response.content_length().is_some_and(|size| size > 8192) {
        return Err("Device protection response too large".into());
    }
    let mut bytes = Vec::new();
    response
        .take(8193)
        .read_to_end(&mut bytes)
        .map_err(|_| "Device protection response unavailable")?;
    if bytes.len() > 8192 {
        return Err("Device protection response too large".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid device protection response".into())
}

#[allow(clippy::too_many_arguments)]
pub(super) fn enroll(
    directory: &Path,
    core: &mut Core,
    root: KeyHandle,
    device: &str,
    tenant: &str,
    account: &str,
    epoch: u64,
    signing: &SigningKey,
    client: &reqwest::blocking::Client,
    origin: &str,
    cookie: &str,
    csrf: &str,
) -> Result<(), String> {
    let existing = load(directory, device)?;
    if existing.as_ref().is_some_and(|record| record.confirmed) {
        return Err("Server device protection changed; local identity was preserved".into());
    }
    let (signer, mut record) = if let Some(record) = existing {
        (restore(core, root, device, &record)?, record)
    } else {
        let id = uuid::Uuid::parse_str(device).map_err(|_| "Invalid device identity")?;
        let made = core
            .create_device_signer(root, id.as_bytes())
            .map_err(|_| "Device protection key generation failed")?;
        (
            made.handle,
            Record {
                version: 1,
                public_key: URL_SAFE_NO_PAD.encode(made.public_key),
                envelope: URL_SAFE_NO_PAD.encode(made.envelope),
                confirmed: false,
            },
        )
    };
    let result = (|| {
        save(directory, device, &record)?;
        let binding = bounded_json(post(
            client,
            origin,
            "/api/v1/devices/pqc/start",
            csrf,
            cookie,
            &json!({"publicKey":record.public_key}),
        )?)?;
        let expires = binding["expiresAt"]
            .as_str()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok());
        let observed = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
            .ok_or("System clock unavailable")?;
        let age = expires.map_or(-1, |value| {
            value.timestamp_millis().checked_sub(observed).unwrap_or(-1)
        });
        if binding["protocolVersion"] != 1
            || binding["purpose"] != "device-pqc-enrollment"
            || binding["tenantId"] != tenant
            || binding["accountId"] != account
            || binding["deviceId"] != device
            || binding["credentialEpoch"] != epoch
            || binding["publicKey"] != record.public_key
            || !binding["currentPublicKey"].is_null()
            || binding["generation"] != 1
            || !(1..=300_000).contains(&age)
            || binding.as_object().is_none_or(|object| object.len() != 11)
            || binding["challengeId"]
                .as_str()
                .is_none_or(|value| value.len() != 43 || URL_SAFE_NO_PAD.decode(value).is_err())
        {
            return Err("Device protection binding changed".into());
        }
        let sorted: std::collections::BTreeMap<_, _> = binding
            .as_object()
            .ok_or("Invalid device enrollment binding")?
            .iter()
            .collect();
        let message =
            serde_json::to_vec(&sorted).map_err(|_| "Invalid device enrollment binding")?;
        let pq = core
            .sign_device(signer, Purpose::TrustTransition, &message)
            .map_err(|_| "Device protection proof failed")?;
        let response = bounded_json(post(
            client,
            origin,
            "/api/v1/devices/pqc/complete",
            csrf,
            cookie,
            &json!({"challengeId":binding["challengeId"],"signature":URL_SAFE_NO_PAD.encode(signing.sign(&message).to_bytes()),"pqSignature":URL_SAFE_NO_PAD.encode(pq)}),
        )?)?;
        if response["suite"] != "Ed25519+ML-DSA-65"
            || response["generation"] != 1
            || response["requiresReauthentication"] != true
        {
            return Err("Device protection enrollment was not confirmed".into());
        }
        record.confirmed = true;
        save(directory, device, &record)
    })();
    let _ = core.release(signer);
    result
}

pub(super) fn confirmed(record: &Record) -> bool {
    record.confirmed
}

pub(super) fn confirm(directory: &Path, device: &str, record: &mut Record) -> Result<(), String> {
    record.confirmed = true;
    save(directory, device, record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier};
    use std::net::TcpListener;

    #[test]
    #[allow(clippy::too_many_lines)]
    fn native_enrollment_persists_before_enforcement_and_restores_the_same_key() {
        let directory = crate::test_support::temp_dir()
            .join(format!("127v-pq-native-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let tenant = uuid::Uuid::new_v4();
        let account = uuid::Uuid::new_v4();
        let device = uuid::Uuid::new_v4();
        let mut core = Core::new();
        let mut template = [0; 77];
        template[0] = 1;
        template[1..17].copy_from_slice(tenant.as_bytes());
        template[17..33].copy_from_slice(account.as_bytes());
        template[68] = 1;
        template[76] = 1;
        let mut credentials = [0; 64];
        get_test_entropy(&mut credentials);
        let root = core
            .create_root(&template, &credentials[..32], &credentials[32..])
            .unwrap()
            .handle
            .unwrap();
        let mut ed_seed = [0; 32];
        get_test_entropy(&mut ed_seed);
        let signing = SigningKey::from_bytes(&ed_seed);
        let verifying = signing.verifying_key();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let fixture_dir = directory.clone();
        let worker = std::thread::spawn(move || {
            let mut binding = Value::Null;
            for phase in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut part = [0; 4096];
                let (header_end, size) = loop {
                    let count = stream.read(&mut part).unwrap();
                    assert!(count > 0);
                    request.extend_from_slice(&part[..count]);
                    if let Some(end) = request.windows(4).position(|bytes| bytes == b"\r\n\r\n") {
                        let headers = String::from_utf8_lossy(&request[..end]);
                        let size = headers
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length: ")
                                    .map(str::to_owned)
                            })
                            .unwrap()
                            .parse::<usize>()
                            .unwrap();
                        break (end + 4, size);
                    }
                };
                while request.len() < header_end + size {
                    let count = stream.read(&mut part).unwrap();
                    assert!(count > 0);
                    request.extend_from_slice(&part[..count]);
                }
                let body: Value =
                    serde_json::from_slice(&request[header_end..header_end + size]).unwrap();
                let response = if phase == 0 {
                    let saved = load(&fixture_dir, &device.to_string()).unwrap().unwrap();
                    assert!(!saved.confirmed);
                    assert_eq!(saved.public_key, body["publicKey"]);
                    let expires =
                        std::time::SystemTime::now() + std::time::Duration::from_secs(240);
                    let expires: chrono::DateTime<chrono::Utc> = expires.into();
                    let mut challenge = [0; 32];
                    get_test_entropy(&mut challenge);
                    binding = json!({"protocolVersion":1,"purpose":"device-pqc-enrollment","tenantId":tenant.to_string(),"accountId":account.to_string(),
                        "deviceId":device.to_string(),"credentialEpoch":1,"generation":1,"currentPublicKey":null,"publicKey":body["publicKey"],
                        "challengeId":URL_SAFE_NO_PAD.encode(challenge),"expiresAt":expires.to_rfc3339_opts(chrono::SecondsFormat::Millis,true)});
                    binding.clone()
                } else {
                    let sorted: std::collections::BTreeMap<_, _> =
                        binding.as_object().unwrap().iter().collect();
                    let message = serde_json::to_vec(&sorted).unwrap();
                    verifying
                        .verify(
                            &message,
                            &Signature::from_slice(
                                &URL_SAFE_NO_PAD
                                    .decode(body["signature"].as_str().unwrap())
                                    .unwrap(),
                            )
                            .unwrap(),
                        )
                        .unwrap();
                    vaults_crypto::pqc::verify(
                        &URL_SAFE_NO_PAD
                            .decode(binding["publicKey"].as_str().unwrap())
                            .unwrap(),
                        Purpose::TrustTransition,
                        &message,
                        &URL_SAFE_NO_PAD
                            .decode(body["pqSignature"].as_str().unwrap())
                            .unwrap(),
                    )
                    .unwrap();
                    json!({"suite":"Ed25519+ML-DSA-65","generation":1,"requiresReauthentication":true})
                };
                let body = response.to_string();
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            }
        });
        let client = crate::native_http_builder()
            .unwrap()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap();
        enroll(
            &directory,
            &mut core,
            root,
            &device.to_string(),
            &tenant.to_string(),
            &account.to_string(),
            1,
            &signing,
            &client,
            &endpoint,
            "fixture-cookie",
            "fixture-csrf",
        )
        .unwrap();
        worker.join().unwrap();
        let record = load(&directory, &device.to_string()).unwrap().unwrap();
        assert!(record.confirmed);
        let proof = proof(
            &mut core,
            root,
            &device.to_string(),
            &record,
            b"fresh native authentication fixture",
        )
        .unwrap();
        vaults_crypto::pqc::verify(
            &URL_SAFE_NO_PAD.decode(&record.public_key).unwrap(),
            Purpose::DeviceAuthentication,
            b"fresh native authentication fixture",
            &URL_SAFE_NO_PAD.decode(proof).unwrap(),
        )
        .unwrap();
        assert!(
            enroll(
                &directory,
                &mut core,
                root,
                &device.to_string(),
                &tenant.to_string(),
                &account.to_string(),
                1,
                &signing,
                &client,
                &endpoint,
                "fixture-cookie",
                "fixture-csrf"
            )
            .is_err()
        );
        core.lock();
        std::fs::remove_dir_all(directory).unwrap();
    }

    fn get_test_entropy(bytes: &mut [u8]) {
        use rand_core::RngCore;
        rand_core::OsRng.fill_bytes(bytes);
    }
}
