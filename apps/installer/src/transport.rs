use crate::Release;
use reqwest::blocking::{Client, Response};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use vaults_installer::{Artifact, Invitation, Result};

pub struct Api {
    client: Client,
    invitation: Invitation,
}
impl Api {
    pub fn new(invitation: Invitation) -> Result<Self> {
        Ok(Self {
            client: client()?,
            invitation,
        })
    }
    pub fn request(&self, action: &str, body: Option<&serde_json::Value>) -> Result<Response> {
        let client_action;
        let action = if self.invitation.client_only {
            client_action = if action == "installer" {
                "client-installer".to_owned()
            } else if action.starts_with("artifacts/") {
                format!("client-{action}")
            } else {
                return Err(
                    "Client download links cannot access server licensing or billing".into(),
                );
            };
            &client_action
        } else {
            action
        };
        let url = format!(
            "{}/api/trials/{}/{}",
            self.invitation.origin, self.invitation.id, action
        );
        let request = if let Some(value) = body {
            self.client.post(url).json(value)
        } else {
            self.client.get(url)
        };
        let (stage, request) = match action {
            "installer" | "client-installer" => (
                "checking the setup link and package catalogue",
                request.timeout(Duration::from_secs(45)),
            ),
            "activate" => (
                "activating the server license",
                request.timeout(Duration::from_secs(45)),
            ),
            "license" => (
                "getting the signed server license",
                request.timeout(Duration::from_secs(45)),
            ),
            "subscription" => (
                "getting subscription settings",
                request.timeout(Duration::from_secs(45)),
            ),
            _ => ("downloading the package", request),
        };
        let response = request
            .bearer_auth(&self.invitation.token)
            .header("Origin", &self.invitation.origin)
            .header(
                "X-127Vaults-Installer-Version",
                env!("VAULTS_INSTALLER_VERSION"),
            )
            .send()
            .map_err(|error| {
                let reason = if error.is_timeout() {
                    "The private download service timed out"
                } else if error.is_connect() {
                    "Could not connect to the private download service"
                } else {
                    "The request to the private download service failed"
                };
                format!("{reason} while {stage}. Check internet access and HTTPS connectivity, then rerun with the same link. If it persists, contact support with the failed step and installer version.")
            })?;
        if !response.status().is_success() {
            return Err(service_status(
                response.status().as_u16(),
                stage,
                self.invitation.client_only,
            )
            .into());
        }
        Ok(response)
    }
    pub fn release(&self) -> Result<Release> {
        const LIMIT: u64 = 1024 * 1024;
        let mut bytes = Vec::new();
        self.request("installer", None)?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "The private download service did not finish sending the package catalogue. Check internet access and rerun with the same link. If it persists, contact support with the installer version.")?;
        if bytes.len() as u64 > LIMIT {
            return Err("The package catalogue exceeds the installer's size limit. Download the latest installer and rerun with the same link. If it persists, contact support with the installer version.".into());
        }
        serde_json::from_slice(&bytes).map_err(|_| {
            "The private download service returned unreadable package catalogue data. Download the latest installer and rerun with the same link. If it persists, contact support with the installer version.".into()
        })
    }

    pub fn entitlement_file(&self, action: &str, name: &str, limit: u64) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        self.request(action, None)?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| format!("The private download service did not finish sending the {name}. Check internet access and rerun using the same setup link."))?;
        if bytes.is_empty() || bytes.len() as u64 > limit {
            return Err(format!("The private download service returned an invalid size for the {name}. Contact support with the failed step and installer version before changing the existing license.").into());
        }
        Ok(bytes)
    }

    pub fn download(&self, asset: &Artifact, path: &Path) -> Result<()> {
        asset.validate()?;
        verified_download(
            self.request(&format!("artifacts/{}", asset.id), None)?,
            path,
            &asset.sha256,
            asset.size_bytes,
        )
        .map_err(|error| format!("{error}. Check your connection, free disk space and write access to the installer directory, then rerun with the same link. If package verification fails again, contact support.").into())
    }
}

fn service_status(status: u16, stage: &str, client_only: bool) -> String {
    let next = match status {
        401 | 403 | 404 if client_only => {
            "Ask your administrator for a current client download link if access expired or was revoked. If the link is current and the download still fails, contact support."
        }
        401 | 403 | 404 => {
            "Check access in Manage → Downloads and license. If the link expired or was replaced, copy one current setup link for this installation and rerun. If access is current and the error persists, contact support."
        }
        409 => {
            "Check the installation binding and release access in Manage → Downloads and license. For an existing server, start or update that installation. For a lost server, use Replace server in Manage before fresh setup."
        }
        426 if client_only => {
            "This installer version is retired. Ask your administrator for the current installer, then rerun with your client download link."
        }
        426 => {
            "This installer version is retired. Download the current installer from Manage and rerun with your setup link."
        }
        429 => {
            "The service is rate limiting requests. Wait a few minutes, then rerun with the same link."
        }
        500..=599 => {
            "The private download service failed. Wait a few minutes and rerun with the same link. If it persists, send support the HTTP code, failed step and installer version."
        }
        _ => {
            "The service returned an unexpected response. Check your HTTPS connection or proxy, then rerun with the same link. If it persists, contact support with the HTTP code and failed step."
        }
    };
    format!("Request failed while {stage} (HTTP {status}). {next}")
}

pub fn client() -> Result<Client> {
    Ok(native_client_builder()?
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(3600))
        .user_agent(concat!(
            "127vaults-install/",
            env!("VAULTS_INSTALLER_VERSION")
        ))
        .build()?)
}

pub(crate) fn private_client_builder(ca: &[u8]) -> Result<reqwest::blocking::ClientBuilder> {
    #[cfg(feature = "classical-tls")]
    {
        Ok(native_client_builder()?
            .tls_built_in_root_certs(false)
            .add_root_certificate(reqwest::Certificate::from_pem(ca)?))
    }
    #[cfg(not(feature = "classical-tls"))]
    {
        Ok(vaults_transport::installation_http_builder(ca)?)
    }
}

pub(crate) fn native_client_builder() -> Result<reqwest::blocking::ClientBuilder> {
    #[cfg(feature = "classical-tls")]
    {
        Ok(vaults_transport::compatibility_http_builder()?)
    }
    #[cfg(not(feature = "classical-tls"))]
    {
        Ok(vaults_transport::http_builder()?)
    }
}

pub fn verified_download(
    mut response: Response,
    path: &Path,
    expected: &str,
    limit: u64,
) -> Result<()> {
    response.error_for_status_ref()?;
    if path.exists() {
        return Err("Download destination already exists".into());
    }
    let partial = path.with_extension("partial");
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)?;
    let outcome = (|| -> Result<()> {
        let mut digest = Sha256::new();
        let mut total = 0;
        let mut buffer = vec![0; 65536];
        loop {
            let size = response.read(&mut buffer)?;
            if size == 0 {
                break;
            }
            total += size as u64;
            if total > limit {
                return Err("Download exceeds its declared size".into());
            }
            digest.update(&buffer[..size]);
            file.write_all(&buffer[..size])?;
        }
        if total != limit || hex::encode(digest.finalize()) != expected {
            return Err("Download checksum or size mismatch".into());
        }
        file.sync_all()?;
        Ok(())
    })();
    drop(file);
    if let Err(error) = outcome {
        let _ = fs::remove_file(&partial);
        return Err(error);
    }
    if path.exists() {
        return Err("Download destination already exists".into());
    }
    fs::rename(partial, path)?;
    Ok(())
}

pub fn file_hash(path: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    let mut file = File::open(path)?;
    let mut buffer = vec![0; 65536];
    loop {
        let size = file.read(&mut buffer)?;
        if size == 0 {
            break;
        }
        digest.update(&buffer[..size]);
    }
    Ok(hex::encode(digest.finalize()))
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "requires a disposable PQ TLS fixture"]
    fn disposable_installer_pq_tls() {
        let profile = std::path::PathBuf::from(std::env::var_os("PQC_FIXTURE_PROFILE").unwrap());
        let port: u16 = std::env::var("PQC_FIXTURE_PORT").unwrap().parse().unwrap();
        let ca = std::fs::read(profile.join("installation-ca.pem")).unwrap();
        let client = super::private_client_builder(&ca)
            .unwrap()
            .https_only(true)
            .no_proxy()
            .build()
            .unwrap();
        let response = client
            .get(format!("https://127.0.0.1:{port}/health/live"))
            .send();
        if std::env::var("PQC_FIXTURE_EXPECT_CLASSICAL_REJECT").as_deref() == Ok("1")
            && !cfg!(feature = "classical-tls")
        {
            assert!(response.is_err());
        } else {
            assert_eq!(response.unwrap().status(), reqwest::StatusCode::OK);
        }
    }
    use super::*;
    use std::net::TcpListener;
    #[test]
    fn service_errors_include_the_failed_step_and_recovery_action() {
        for (status, client_only, recovery) in [
            (401, true, "administrator"),
            (401, false, "Downloads and license"),
            (409, false, "Replace server"),
            (426, false, "Download the current installer"),
            (429, false, "Wait a few minutes"),
            (503, false, "same link"),
        ] {
            let message = service_status(status, "checking the package catalogue", client_only);
            assert!(message.contains(&format!("HTTP {status}")));
            assert!(message.contains("checking the package catalogue"));
            assert!(message.contains(recovery));
        }
    }

    fn response(bytes: &'static [u8]) -> Response {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            let _ = socket.read(&mut request).unwrap();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                bytes.len()
            )
            .unwrap();
            socket.write_all(bytes).unwrap();
        });
        vaults_transport::http_builder()
            .unwrap()
            .build()
            .unwrap()
            .get(format!("http://{address}"))
            .send()
            .unwrap()
    }
    #[test]
    fn download_never_commits_corrupt_truncated_or_oversized_payloads() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let path = root.join("package.zip");
        let digest = hex::encode(Sha256::digest(b"verified"));
        for (bytes, size) in [
            (b"tampered".as_slice(), 8),
            (b"short".as_slice(), 8),
            (b"too-long-payload".as_slice(), 8),
        ] {
            assert!(verified_download(response(bytes), &path, &digest, size).is_err());
            assert!(!path.exists());
            assert!(!path.with_extension("partial").exists());
        }
        verified_download(response(b"verified"), &path, &digest, 8).unwrap();
        assert_eq!(file_hash(&path).unwrap(), digest);
        assert_eq!(fs::read(&path).unwrap(), b"verified");
        fs::remove_dir_all(root).unwrap();
    }
}
