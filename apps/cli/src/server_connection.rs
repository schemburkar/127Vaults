//! Portable public server connection files, shared by all desktop platforms.
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use url::Url;

pub(crate) fn verify_server_identity(bytes: &[u8], expected: &str) -> Result<(), String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Identity {
        protocol_version: u32,
        installation_id: uuid::Uuid,
    }
    if bytes.len() > 4096 {
        return Err("Server identity response too large".into());
    }
    let value: Identity = serde_json::from_slice(bytes).map_err(|_| "Invalid server identity")?;
    if value.protocol_version != 1 {
        return Err("Unsupported server identity protocol".into());
    }
    if value.installation_id.to_string() != expected {
        return Err("Server installation identity mismatch; trust was not saved".into());
    }
    Ok(())
}

/// Read first-owner availability using the saved, pinned HTTPS trust only.
///
/// # Errors
/// Fails closed when trust, TLS, connectivity or the bounded response is invalid.
pub fn setup_status(config: &Path) -> Result<serde_json::Value, String> {
    use std::io::Read;
    let origin = super::profile_value(config, "url")?;
    let client = super::trusted_http_builder(config)?
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Server connection failed".to_owned())?;
    let response = client
        .get(format!("{}/api/v1/setup", origin.trim_end_matches('/')))
        .send()
        .map_err(|_| "Server connection failed; check network and certificate".to_owned())?
        .error_for_status()
        .map_err(|_| "Server setup status unavailable".to_owned())?;
    let mut bytes = Vec::new();
    response
        .take(8193)
        .read_to_end(&mut bytes)
        .map_err(|_| "Server response unavailable".to_owned())?;
    if bytes.len() > 8192 {
        return Err("Server response too large".to_owned());
    }
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid server response".to_owned())?;
    let required = value
        .get("ownerRequired")
        .and_then(serde_json::Value::as_bool)
        .ok_or("Invalid setup status")?;
    Ok(serde_json::json!({"ownerRequired":required}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerConnection {
    schema_version: u32,
    kind: String,
    pub server_name: String,
    pub server_url: String,
    pub installation_id: String,
    ca_certificate: String,
    ca_sha256: String,
}

impl ServerConnection {
    /// Parse a bounded public connection document without contacting its server.
    ///
    /// # Errors
    /// Rejects incompatible schemas, unsafe addresses and inconsistent public material.
    pub fn parse(source: &str) -> Result<Self, String> {
        if source.len() > 32768 {
            return Err("Connection file is too large".to_owned());
        }
        let file: Self = serde_json::from_str(source)
            .map_err(|_| "Select a valid 127Vaults server connection file".to_owned())?;
        let url = Url::parse(&file.server_url).map_err(|_| "Invalid server address".to_owned())?;
        let host = url.host_str().unwrap_or_default();
        super::validate_private_url(
            &file.server_url,
            host.ends_with(".ts.net").then_some(host),
            true,
        )?;
        if file.schema_version != 1
            || file.kind != "127vaults-server-connection"
            || file.server_name.trim().is_empty()
            || file.server_name.len() > 400
            || file.server_name.chars().any(char::is_control)
            || uuid::Uuid::parse_str(&file.installation_id).is_err()
            || file.ca_certificate.len() > 16384
            || !file
                .ca_certificate
                .starts_with("-----BEGIN CERTIFICATE-----")
            || !file
                .ca_certificate
                .trim_end()
                .ends_with("-----END CERTIFICATE-----")
            || file
                .ca_certificate
                .matches("-----BEGIN CERTIFICATE-----")
                .count()
                != 1
            || file.ca_certificate.contains("PRIVATE KEY")
            || hex::encode(Sha256::digest(file.ca_certificate.as_bytes())) != file.ca_sha256
        {
            return Err("Invalid server connection details or certificate fingerprint".to_owned());
        }
        Ok(file)
    }

    /// Verify the pinned HTTPS endpoint before saving create-only trust material.
    ///
    /// # Errors
    /// Fails on unavailable Tailscale peers, invalid TLS, filesystem failures or differing saved trust.
    pub fn establish(&self, config: &Path) -> Result<String, String> {
        self.apply(config, false)
    }

    /// Verify and update a self-hosted profile address with the same CA and server ID.
    ///
    /// # Errors
    /// Fails closed for identity, certificate, endpoint, or filesystem mismatches.
    pub fn change_address(&self, config: &Path) -> Result<String, String> {
        self.apply(config, true)
    }

    fn apply(&self, config: &Path, change_address: bool) -> Result<String, String> {
        let url = Url::parse(&self.server_url).map_err(|_| "Invalid server address".to_owned())?;
        let host = url.host_str().unwrap_or_default();
        let tailnet = host.ends_with(".ts.net")
            || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| {
                let o = ip.octets();
                o[0] == 100 && (64..=127).contains(&o[1])
            });
        if tailnet
            && !super::tailscale::discover()?
                .iter()
                .any(|peer| peer.address == host || peer.name.eq_ignore_ascii_case(host))
        {
            return Err("Connect to the server's Tailscale network first".to_owned());
        }
        let temporary =
            std::env::temp_dir().join(format!("127vaults-connection-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&temporary)
            .map_err(|_| "Could not prepare public certificate".to_owned())?;
        let ca = temporary.join("ca.crt");
        let result = (|| {
            fs::write(&ca, &self.ca_certificate)
                .map_err(|_| "Could not read public certificate".to_owned())?;
            super::save_verified_trust(
                &super::TrustArgs {
                    url: self.server_url.clone(),
                    ca,
                    server_id: self.installation_id.clone(),
                    tailscale_name: host.ends_with(".ts.net").then(|| host.to_owned()),
                    tailscale_ip: tailnet,
                    config_dir: config.to_path_buf(),
                },
                change_address,
            )
        })();
        let _ = fs::remove_file(temporary.join("ca.crt"));
        let _ = fs::remove_dir(&temporary);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn file() -> serde_json::Value {
        let pem = "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n";
        serde_json::json!({ "schemaVersion": 1, "kind": "127vaults-server-connection", "serverName": "Family server",
            "serverUrl": "https://192.168.1.10:12780", "installationId": "10000000-0000-4000-8000-000000000001",
            "caCertificate": pem, "caSha256": hex::encode(Sha256::digest(pem.as_bytes())) })
    }
    #[test]
    fn portable_connection_validates_schema_and_public_material() {
        assert!(ServerConnection::parse(&file().to_string()).is_ok());
        for (field, value) in [
            ("schemaVersion", serde_json::json!(2)),
            ("caSha256", serde_json::json!("0".repeat(64))),
            ("serverUrl", serde_json::json!("http://192.168.1.10")),
            ("serverUrl", serde_json::json!("https://evil.example")),
            (
                "serverUrl",
                serde_json::json!("https://192.168.1.10/?token=secret"),
            ),
            ("installationId", serde_json::json!("invalid")),
            ("privateKey", serde_json::json!("secret")),
        ] {
            let mut changed = file();
            changed[field] = value;
            assert!(ServerConnection::parse(&changed.to_string()).is_err());
        }
        assert!(ServerConnection::parse(&" ".repeat(32769)).is_err());
        let duplicate = file().to_string().replacen('{', "{\"schemaVersion\":1,", 1);
        assert!(ServerConnection::parse(&duplicate).is_err());
    }
    #[test]
    fn invalid_certificate_never_persists_a_trust_profile() {
        let config = crate::test_support::temp_dir()
            .join(format!("127v-connection-test-{}", uuid::Uuid::new_v4()));
        assert!(
            ServerConnection::parse(&file().to_string())
                .unwrap()
                .establish(&config)
                .is_err()
        );
        assert!(!config.exists());
    }
}

#[cfg(test)]
mod identity_tests {
    #[test]
    fn identity_is_bounded_exact_and_matches_the_operator_pin() {
        let id = uuid::Uuid::new_v4().to_string();
        let bytes =
            serde_json::to_vec(&serde_json::json!({"protocolVersion":1,"installationId":id}))
                .unwrap();
        assert!(super::verify_server_identity(&bytes, &id).is_ok());
        assert!(super::verify_server_identity(&bytes, &uuid::Uuid::new_v4().to_string()).is_err());
        for bytes in [
            vec![b'x'; 4097],
            b"{}".to_vec(),
            serde_json::to_vec(
                &serde_json::json!({"protocolVersion":1,"installationId":id,"extra":true}),
            )
            .unwrap(),
        ] {
            assert!(super::verify_server_identity(&bytes, &id).is_err());
        }
    }
}
