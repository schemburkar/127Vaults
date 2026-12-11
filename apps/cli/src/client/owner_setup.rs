//! Native first-owner ceremony over the profile's pinned PQ transport.
use super::*;
use ed25519_dalek::{Signature, Verifier};
use rand_core::{OsRng, RngCore};
use std::io::Read;

fn response(response: reqwest::blocking::Response) -> Result<Value, String> {
    let mut bytes = Vec::new();
    response
        .take(32769)
        .read_to_end(&mut bytes)
        .map_err(|_| "Owner setup response unavailable")?;
    if bytes.len() > 32768 {
        return Err("Owner setup response too large".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid owner setup response".into())
}

/// Credentials stay in the caller's zeroizing buffers. The server receives only
/// the reviewed OPAQUE upload, wrapped root and activation proof.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
pub fn create_owner(
    config: &Path,
    username: &str,
    email: &str,
    token: &str,
    secret_hex: &str,
    password: &[u8],
) -> Result<(), String> {
    crate::namespace::validate_profile(config)?;
    let pending = load_pending(config)?;
    if config.join("device.conf").exists() && pending.is_none() {
        return Err("This profile already has a device; use a fresh client profile".into());
    }
    if username.is_empty()
        || username.len() > 128
        || email.len() > 254
        || !email.contains('@')
        || !token.starts_with("127V-B1-")
        || token.len() != 51
        || password.len() < 20
        || password.len() > 1024
    {
        return Err(
            "Enter a username, email, first-owner code and a 20–1024 byte master password".into(),
        );
    }
    let mut secret = zeroize::Zeroizing::new([0u8; 32]);
    hex::decode_to_slice(secret_hex, &mut *secret)
        .map_err(|_| "Account secret must contain 64 hexadecimal characters")?;
    let origin = profile(&config.join("trust.conf"), "url")?
        .trim_end_matches('/')
        .to_owned();
    let server = profile(&config.join("trust.conf"), "server_id")?;
    let client = crate::trusted_http_builder(config)?
        .build()
        .map_err(|_| "Could not initialize pinned HTTPS")?;
    let ceremony = client
        .get(format!("{origin}/api/v1/ceremony"))
        .send()
        .map_err(|e| server_connection_error(&e))?;
    if ceremony.status() != StatusCode::OK {
        return Err("Owner setup ceremony unavailable".into());
    }
    let cookie = ceremony
        .headers()
        .get(SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .ok_or("Invalid ceremony cookie")?
        .to_owned();
    let csrf = response(ceremony)?["csrf"]
        .as_str()
        .ok_or("Invalid ceremony response")?
        .to_owned();
    if let Some(saved) = &pending {
        if saved.origin != origin
            || saved.server != server
            || saved.username != username
            || saved.email != email
        {
            return Err("Pending owner setup belongs to a different server or account; preserve this profile".into());
        }
        if super::unlock(config, username, secret_hex, password).is_ok_and(|session| session.online)
        {
            fs::remove_file(config.join("owner-setup-pending.json"))
                .map_err(|_| "Could not clear confirmed owner setup")?;
            return Ok(());
        }
    }
    let account_id = pending
        .as_ref()
        .map(|saved| {
            uuid::Uuid::parse_str(saved.candidate["accountId"].as_str().unwrap_or_default())
        })
        .transpose()
        .map_err(|_| "Invalid pending owner account")?
        .unwrap_or_else(uuid::Uuid::new_v4);
    let device_id = pending
        .as_ref()
        .map(|saved| {
            uuid::Uuid::parse_str(saved.candidate["deviceId"].as_str().unwrap_or_default())
        })
        .transpose()
        .map_err(|_| "Invalid pending owner device")?
        .unwrap_or_else(uuid::Uuid::new_v4);
    let started = opaque::client_registration_start(&secret[..], password)
        .map_err(|_| "Owner credential preparation failed")?;
    let begun = response(post(
        &client,
        &origin,
        "/api/v1/onboarding/register",
        &csrf,
        &cookie,
        &json!({"accountId":account_id,"deviceId":device_id,"email":email,"token":token,"request":URL_SAFE_NO_PAD.encode(&started.message)}),
    )?)?;
    let (binding_origin, tenant, account, device, epoch, attempt, server_key) =
        parse_binding(&bytes(&begun, "binding")?)?;
    if binding_origin != crate::http_origin(&origin)?
        || uuid::Uuid::from_bytes(tenant).to_string() != server
        || account != *account_id.as_bytes()
        || device != *device_id.as_bytes()
        || epoch != 1
    {
        return Err("Owner registration identity mismatch".into());
    }
    let upload = opaque::client_registration_finish(
        &started.state,
        &secret[..],
        password,
        &bytes(&begun, "response")?,
        Binding {
            origin: binding_origin.as_bytes(),
            installation: tenant,
            account,
            device,
            epoch,
            attempt,
            server_public_key: server_key,
        },
    )
    .map_err(|_| "Owner credential registration failed")?;
    let (candidate, signing) = if let Some(saved) = &pending {
        let signing = stored_signing_key(config, &server, &device_id.to_string(), true)?;
        let mut candidate = saved.candidate.clone();
        let descriptor = bytes(&candidate, "wrappedRootDescriptor")?;
        let envelope = bytes(&candidate, "wrappedRootEnvelope")?;
        let directory = bytes(&candidate, "privateDirectory")?;
        let public = signing.verifying_key().to_bytes();
        if bytes(&candidate, "signingPublicKey")? != public {
            return Err("Pending owner device key changed".into());
        }
        let mut core = Core::new();
        core.unwrap_root(&envelope, &descriptor, password, &secret[..])
            .map_err(|_| "Use the same account secret and password to retry pending owner setup")?;
        // The previous activation signature authenticates the saved encrypted root/directory.
        let previous = activation_frame(
            device,
            public,
            &bytes(&candidate, "opaqueUpload")?,
            &descriptor,
            &envelope,
            &directory,
        )?;
        signing
            .verifying_key()
            .verify(
                &previous,
                &Signature::from_slice(&bytes(&candidate, "activationSignature")?)
                    .map_err(|_| "Invalid pending activation")?,
            )
            .map_err(|_| "Pending owner setup changed")?;
        let activation =
            activation_frame(device, public, &upload, &descriptor, &envelope, &directory)?;
        candidate["opaqueUpload"] = URL_SAFE_NO_PAD.encode(&upload).into();
        candidate["registrationArtifact"] = begun["registrationArtifact"].clone();
        candidate["activationSignature"] = URL_SAFE_NO_PAD
            .encode(signing.sign(&activation).to_bytes())
            .into();
        (candidate, signing)
    } else {
        make_candidate(
            tenant,
            account,
            device,
            username,
            email,
            &upload,
            &begun["registrationArtifact"],
            password,
            &secret[..],
        )?
    };
    crate::store_device_key(&server, &device_id.to_string(), signing.as_bytes())?;
    let journal = PendingOwner {
        version: 1,
        origin: origin.clone(),
        server: server.clone(),
        username: username.into(),
        email: email.into(),
        candidate: candidate.clone(),
    };
    let mut file =
        atomic_write_file::AtomicWriteFile::open(config.join("owner-setup-pending.json"))
            .map_err(|_| "Could not save pending owner setup")?;
    file.write_all(
        &serde_json::to_vec(&journal).map_err(|_| "Could not encode pending owner setup")?,
    )
    .and_then(|()| file.commit())
    .map_err(|_| "Could not persist pending owner setup")?;
    // Keep the protected device identity available if the server commits but its
    // response is lost. An unconfirmed result must be checked with normal login.
    let device_profile =
        format!("version=1\ndevice_id={device_id}\nserver_id={server}\nusername={username}\n");
    crate::write_new_or_equal(&config.join("device.conf"), device_profile.as_bytes())?;
    let completed = response(post(&client,&origin,"/api/v1/onboarding/register",&csrf,&cookie,&json!({"token":token,"candidate":candidate}))
        .map_err(|error| format!("{error}. Owner creation is unconfirmed; try normal login with this profile before starting another setup"))?)?;
    if completed["accountId"].as_str() != Some(&account_id.to_string())
        || completed["deviceId"].as_str() != Some(&device_id.to_string())
    {
        return Err(
            "Owner setup returned a different identity; normal login must confirm this profile"
                .into(),
        );
    }
    fs::remove_file(config.join("owner-setup-pending.json"))
        .map_err(|_| "Could not clear completed owner setup")?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn make_candidate(
    tenant: [u8; 16],
    account: [u8; 16],
    device: [u8; 16],
    username: &str,
    email: &str,
    upload: &[u8],
    artifact: &Value,
    password: &[u8],
    secret: &[u8],
) -> Result<(Value, SigningKey), String> {
    let mut template = [0u8; 77];
    template[0] = 1;
    template[1..17].copy_from_slice(&tenant);
    template[17..33].copy_from_slice(&account);
    template[65..69].copy_from_slice(&1u32.to_be_bytes());
    template[69..77].copy_from_slice(&1u64.to_be_bytes());
    let mut core = Core::new();
    let wrapped = core
        .create_root(&template, password, secret)
        .map_err(|_| "Owner root creation failed")?;
    let directory = core
        .create_empty_directory(wrapped.handle.ok_or("Owner root unavailable")?)
        .map_err(|_| "Owner directory creation failed")?;
    let mut seed = zeroize::Zeroizing::new([0u8; 32]);
    OsRng
        .try_fill_bytes(&mut *seed)
        .map_err(|_| "Device entropy unavailable")?;
    let signing = SigningKey::from_bytes(&seed);
    let public = signing.verifying_key().to_bytes();
    let activation = activation_frame(
        device,
        public,
        upload,
        &wrapped.context,
        &wrapped.envelope,
        &directory,
    )?;
    let candidate = json!({"accountId":uuid::Uuid::from_bytes(account),"deviceId":uuid::Uuid::from_bytes(device),"username":username,"displayName":username,"email":email,
        "signingPublicKey":URL_SAFE_NO_PAD.encode(public),"opaqueUpload":URL_SAFE_NO_PAD.encode(upload),
        "registrationArtifact":artifact,"activationSignature":URL_SAFE_NO_PAD.encode(signing.sign(&activation).to_bytes()),
        "privateDirectory":URL_SAFE_NO_PAD.encode(&directory),"wrappedRootDescriptor":URL_SAFE_NO_PAD.encode(wrapped.context),"wrappedRootEnvelope":URL_SAFE_NO_PAD.encode(&wrapped.envelope)});
    Ok((candidate, signing))
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PendingOwner {
    version: u8,
    origin: String,
    server: String,
    username: String,
    email: String,
    candidate: Value,
}
fn load_pending(config: &Path) -> Result<Option<PendingOwner>, String> {
    let file = match fs::File::open(config.join("owner-setup-pending.json")) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Pending owner setup unavailable".into()),
    };
    let mut bytes = Vec::new();
    file.take(32769)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read pending owner setup")?;
    if bytes.len() > 32768 {
        return Err("Pending owner setup too large".into());
    }
    let saved: PendingOwner =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid pending owner setup")?;
    let fields = [
        "accountId",
        "activationSignature",
        "deviceId",
        "displayName",
        "email",
        "opaqueUpload",
        "privateDirectory",
        "registrationArtifact",
        "signingPublicKey",
        "username",
        "wrappedRootDescriptor",
        "wrappedRootEnvelope",
    ];
    if saved.version != 1
        || saved.candidate.as_object().is_none_or(|value| {
            value.len() != fields.len() || fields.iter().any(|field| !value.contains_key(*field))
        })
        || saved.candidate["username"] != saved.username
        || saved.candidate["email"] != saved.email
    {
        return Err("Invalid pending owner setup".into());
    }
    Ok(Some(saved))
}
fn activation_frame(
    device: [u8; 16],
    public: [u8; 32],
    upload: &[u8],
    descriptor: &[u8],
    envelope: &[u8],
    directory: &[u8],
) -> Result<Vec<u8>, String> {
    let record = opaque::server_registration_finish(upload)
        .map_err(|_| "Invalid owner registration record")?;
    let mut frame = b"127Vaults/first-device-activation/1\0".to_vec();
    frame.extend(device);
    frame.extend(public);
    for value in [&record[..], descriptor, envelope, directory] {
        frame.extend(Sha512::digest(value));
    }
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signature, Verifier};
    #[test]
    fn pending_owner_input_is_bounded_and_never_accepts_unknown_wrapper_fields() {
        let root = crate::test_support::temp_dir()
            .join(format!("127v-owner-pending-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("owner-setup-pending.json");
        assert!(load_pending(&root).unwrap().is_none());
        fs::write(&path, vec![b' '; 32769]).unwrap();
        assert!(load_pending(&root).unwrap_err().contains("too large"));
        fs::write(&path, br#"{"version":1,"unexpected":true}"#).unwrap();
        assert!(load_pending(&root).is_err());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn native_owner_candidate_roundtrip_uses_reviewed_crypto_and_matches_server_activation_frame() {
        let tenant = *uuid::Uuid::new_v4().as_bytes();
        let account = *uuid::Uuid::new_v4().as_bytes();
        let device = *uuid::Uuid::new_v4().as_bytes();
        let mut secret = zeroize::Zeroizing::new([0u8; 32]);
        OsRng.try_fill_bytes(&mut *secret).unwrap();
        let password = zeroize::Zeroizing::new(uuid::Uuid::new_v4().to_string());
        let setup = opaque::server_setup().unwrap();
        let mut attempt = [0u8; 32];
        OsRng.try_fill_bytes(&mut attempt).unwrap();
        let binding = Binding {
            origin: b"https://owner.example.invalid",
            installation: tenant,
            account,
            device,
            epoch: 1,
            attempt,
            server_public_key: opaque::server_public_key(&setup).unwrap(),
        };
        let started = opaque::client_registration_start(&secret[..], password.as_bytes()).unwrap();
        let response =
            opaque::server_registration_start(&setup, &started.message, binding).unwrap();
        let upload = opaque::client_registration_finish(
            &started.state,
            &secret[..],
            password.as_bytes(),
            &response,
            binding,
        )
        .unwrap();
        let (candidate, signing) = make_candidate(
            tenant,
            account,
            device,
            "owner",
            "owner@example.invalid",
            &upload,
            &json!("fixture-artifact"),
            password.as_bytes(),
            &secret[..],
        )
        .unwrap();
        let descriptor = bytes(&candidate, "wrappedRootDescriptor").unwrap();
        let envelope = bytes(&candidate, "wrappedRootEnvelope").unwrap();
        let directory = bytes(&candidate, "privateDirectory").unwrap();
        assert_eq!(directory.len(), 102);
        let mut core = Core::new();
        let root = core
            .unwrap_root(&envelope, &descriptor, password.as_bytes(), &secret[..])
            .unwrap();
        core.create_private_vault(root, &directory).unwrap();
        let record = opaque::server_registration_finish(&upload).unwrap();
        let mut frame = b"127Vaults/first-device-activation/1\0".to_vec();
        frame.extend(device);
        frame.extend(bytes(&candidate, "signingPublicKey").unwrap());
        for value in [&record[..], &descriptor[..], &envelope[..], &directory[..]] {
            frame.extend(Sha512::digest(value));
        }
        signing
            .verifying_key()
            .verify(
                &frame,
                &Signature::from_slice(&bytes(&candidate, "activationSignature").unwrap()).unwrap(),
            )
            .unwrap();
        let mut wrong = secret.to_vec();
        wrong[0] ^= 1;
        assert!(
            core.unwrap_root(&envelope, &descriptor, password.as_bytes(), &wrong)
                .is_err()
        );
    }
}
