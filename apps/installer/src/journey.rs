//! Role selection, portable connection handoff and resumable user-facing progress.
use clap::ValueEnum;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use vaults_installer::{Product, Result};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Intent {
    Host,
    Join,
    Repair,
}
pub fn recommended(intent: Intent, existing: &[Product]) -> Vec<Product> {
    match intent {
        Intent::Host => vec![Product::Server, Product::Desktop, Product::Extension],
        Intent::Repair if !existing.is_empty() => existing.to_vec(),
        Intent::Join | Intent::Repair => vec![Product::Desktop, Product::Extension],
    }
}

pub fn connection_path(input: &str, home: Option<&Path>) -> Result<PathBuf> {
    connection_path_for(input, home, cfg!(windows))
}

fn connection_path_for(input: &str, home: Option<&Path>, windows: bool) -> Result<PathBuf> {
    let input = input.trim();
    if input.is_empty() || input.len() > 8192 || input.chars().any(char::is_control) {
        return Err("Enter the path to your downloaded .127vaults-server file".into());
    }
    if input.starts_with("https://") || input.starts_with("http://") {
        return Err("This is a link, not a file path. Select the downloaded .127vaults-server file here; paste your client download link at the following prompt".into());
    }
    if input.starts_with('{') || input.starts_with('[') {
        return Err("Enter the downloaded connection file's path, not its contents".into());
    }
    if input.starts_with("file://") {
        let url = url::Url::parse(input)?;
        if url.host_str().is_some_and(|host| host != "localhost")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Use a local connection file path".into());
        }
        return url
            .to_file_path()
            .map_err(|()| "Invalid local file URL".into());
    }
    if Path::new(input).is_file() {
        return Ok(PathBuf::from(input));
    }
    let path = if windows {
        if let Some(inner) = input.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
            inner.to_owned()
        } else if let Some(inner) = input.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
            inner.replace("''", "'")
        } else {
            input.to_owned()
        }
    } else {
        // Decode Terminal drag-and-drop quoting as data; never execute a shell.
        let mut value = String::new();
        let mut quote = None;
        let mut chars = input.chars();
        while let Some(ch) = chars.next() {
            match (quote, ch) {
                (None, '\'' | '"') => quote = Some(ch),
                (Some(current), closing) if current == closing => quote = None,
                (Some('\''), _) => value.push(ch),
                (_, '\\') => value.push(
                    chars
                        .next()
                        .ok_or("Incomplete escaped connection file path")?,
                ),
                _ => value.push(ch),
            }
        }
        if quote.is_some() {
            return Err("Close the quotes around the connection file path".into());
        }
        value
    };
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        return Ok(home
            .ok_or("Cannot resolve your home folder; enter the full file path")?
            .join(rest));
    }
    Ok(PathBuf::from(path))
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connection {
    schema_version: u32,
    kind: String,
    pub server_name: String,
    pub server_url: String,
    installation_id: String,
    ca_certificate: String,
    ca_sha256: String,
}
impl Connection {
    pub fn read(path: &Path) -> Result<Self> {
        let mut bytes = Vec::new();
        if path.to_string_lossy().starts_with("https:")
            || path.to_string_lossy().starts_with("http:")
        {
            return Err("A connection file path is required here. The client download link belongs in the following link prompt".into());
        }
        fs::File::open(path).map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => format!("Connection file not found: {}. Paste its full path or drag the downloaded .127vaults-server file here", path.display()),
            _ => format!("Cannot open the connection file {}: {error}", path.display()),
        })?.take(32769).read_to_end(&mut bytes)?;
        if bytes.len() > 32768 {
            return Err("Connection file is too large".into());
        }
        let value: Self = serde_json::from_slice(&bytes)?;
        let url = url::Url::parse(&value.server_url)?;
        if value.schema_version != 1
            || value.kind != "127vaults-server-connection"
            || value.server_name.is_empty()
            || value.server_name.len() > 400
            || value.server_name.chars().any(char::is_control)
            || url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
            || uuid::Uuid::parse_str(&value.installation_id).is_err()
            || value.ca_certificate.contains("PRIVATE KEY")
            || hex::encode(Sha256::digest(value.ca_certificate.as_bytes())) != value.ca_sha256
        {
            return Err("Invalid public server connection file".into());
        }
        reqwest::Certificate::from_pem(value.ca_certificate.as_bytes())?;
        Ok(value)
    }
    pub fn save(&self, root: &Path) -> Result<std::path::PathBuf> {
        let path = root.join("server-connection.127vaults-server");
        let mut file = atomic_write_file::AtomicWriteFile::open(&path)?;
        file.write_all(&serde_json::to_vec_pretty(self)?)?;
        file.commit()?;
        Ok(path)
    }
    pub fn save_public_ca(&self, root: &Path) -> Result<(std::path::PathBuf, String)> {
        let path = root.join("127vaults-public-ca.crt");
        let mut file = atomic_write_file::AtomicWriteFile::open(&path)?;
        file.write_all(self.ca_certificate.as_bytes())?;
        file.commit()?;
        Ok((path, self.ca_sha256.clone()))
    }
}
#[derive(Serialize)]
pub struct NextStep {
    pub component: String,
    pub package_state: &'static str,
    pub state: &'static str,
    pub readiness_basis: &'static str,
    pub action: &'static str,
}
pub fn next_step(product: Product, installed: bool) -> NextStep {
    NextStep {
        component: product.name().to_owned(),
        package_state: if installed {
            "installed"
        } else {
            "not-installed"
        },
        readiness_basis: "not-checked",
        state: if installed {
            "needs-setup"
        } else {
            "not-installed"
        },
        action: match product {
            Product::Server => {
                "Open your server web address to finish owner setup; use Server administration to check readiness."
            }
            Product::Desktop => {
                "Open Desktop, import the shared server connection, sign in and approve this device."
            }
            Product::Extension => {
                "Open your browser extension and connect it to an unlocked Desktop, CLI or web vault."
            }
            Product::Cli => "Enroll this CLI from an existing trusted device, then run login.",
            Product::Pwa => {
                "Open the private HTTPS web vault, establish browser trust, then choose Install app."
            }
        },
    }
}
pub fn save_progress(root: &Path, steps: &[NextStep]) -> Result<()> {
    let ready: Vec<String> = fs::read(root.join("setup-checklist.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let steps: Vec<_> = steps.iter().map(|step| {
        let confirmed = step.package_state == "installed" && ready.contains(&step.component);
        serde_json::json!({"component":step.component,"packageState":step.package_state,
            "state":if confirmed {"ready"} else {step.state},
            "readinessBasis":if confirmed {"user-confirmed; check current client status"} else {step.readiness_basis},"action":step.action})
    }).collect();
    let mut file = atomic_write_file::AtomicWriteFile::open(root.join("next-steps.json"))?;
    file.write_all(&serde_json::to_vec_pretty(
        &serde_json::json!({"version":1,"steps":steps}),
    )?)?;
    file.commit()?;
    Ok(())
}

pub fn progress_step(root: &Path, product: Product, installed: bool) -> NextStep {
    let mut step = next_step(product, installed);
    let ready: Vec<String> = fs::read(root.join("setup-checklist.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    if installed && ready.iter().any(|name| name == product.name()) {
        step.state = "ready";
        step.readiness_basis = "user-confirmed; check current client status";
    }
    step
}

pub fn review(root: &Path, products: &[Product]) -> Result<()> {
    let previous: Vec<String> = fs::read(root.join("setup-checklist.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let mut ready = Vec::new();
    for product in products {
        cliclack::log::info(next_step(*product, true).action)?;
        if cliclack::confirm(format!("Is {} configured and working? This records your confirmation, not a live health check.", product.name()))
            .initial_value(previous.iter().any(|name| name == product.name())).interact()? {
            ready.push(product.name());
        }
    }
    let mut file = atomic_write_file::AtomicWriteFile::open(root.join("setup-checklist.json"))?;
    file.write_all(&serde_json::to_vec_pretty(&ready)?)?;
    file.commit()?;
    save_progress(
        root,
        &products
            .iter()
            .map(|product| next_step(*product, true))
            .collect::<Vec<_>>(),
    )
}

/// Launch only the installed Desktop with a public file; never pass setup credentials.
pub fn open_desktop(root: &Path) -> Result<()> {
    #[cfg(windows)]
    let executable = {
        let output = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command",
            "$p=(Get-Item 'HKCU:\\Software\\127Vaults\\127Vaults Desktop' -ErrorAction Stop).GetValue(''); Join-Path $p 'vaults-desktop-poc.exe'"]).output()?;
        if !output.status.success() {
            return Err("Desktop installation not found; open it from your app launcher".into());
        }
        std::path::PathBuf::from(String::from_utf8(output.stdout)?.trim())
    };
    #[cfg(not(windows))]
    let executable = root.join("127vaults-desktop.AppImage");
    if !executable.is_absolute() || !executable.is_file() {
        return Err("Desktop launcher not found; open the installed Desktop app".into());
    }
    let mut command = std::process::Command::new(executable);
    let file = root.join("server-connection.127vaults-server");
    if file.is_file() {
        Connection::read(&file)?;
        command.arg("--connection-file").arg(file);
    }
    command.spawn()?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn connection_paths_accept_terminal_drag_drop_quotes_home_and_file_urls() {
        let home = Path::new("/Users/example");
        let expected = PathBuf::from("/Users/example/Downloads/127vaults (2).127vaults-server");
        for input in [
            "/Users/example/Downloads/127vaults (2).127vaults-server",
            "'/Users/example/Downloads/127vaults (2).127vaults-server'",
            "\"/Users/example/Downloads/127vaults (2).127vaults-server\"",
            r"/Users/example/Downloads/127vaults\ \(2\).127vaults-server",
            "~/Downloads/127vaults (2).127vaults-server",
        ] {
            assert_eq!(
                connection_path_for(input, Some(home), false).unwrap(),
                expected
            );
        }
        let windows = r"C:\Users\example\Downloads\127vaults (2).127vaults-server";
        for input in [
            windows.to_owned(),
            format!("\"{windows}\""),
            format!("'{windows}'"),
        ] {
            assert_eq!(
                connection_path_for(&input, None, true).unwrap(),
                PathBuf::from(windows)
            );
        }
        let root = std::env::temp_dir().join(format!("127v-path-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let file = root.join("owner's file.127vaults-server");
        fs::write(&file, b"path parsing fixture").unwrap();
        assert_eq!(connection_path(file.to_str().unwrap(), None).unwrap(), file);
        assert_eq!(
            connection_path(url::Url::from_file_path(&file).unwrap().as_str(), None).unwrap(),
            file
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn connection_path_errors_distinguish_links_contents_and_missing_files_without_echoing_tokens()
    {
        let secret = uuid::Uuid::new_v4().to_string();
        let link = format!("https://manage.example.com/join#private.{secret}");
        let error = connection_path(&link, None).unwrap_err().to_string();
        assert!(error.contains("following prompt"));
        assert!(!error.contains(&secret));
        assert!(
            Connection::read(Path::new(&link))
                .err()
                .unwrap()
                .to_string()
                .contains("following link prompt")
        );
        for invalid in [
            "",
            "{\"schemaVersion\":1}",
            "'unfinished",
            "file://remote/share/file",
            "path\nother",
        ] {
            assert!(connection_path_for(invalid, None, false).is_err());
        }
        assert!(connection_path(&"x".repeat(8193), None).is_err());
        let missing =
            std::env::temp_dir().join(format!("missing-{}.127vaults-server", uuid::Uuid::new_v4()));
        let error = match Connection::read(&missing) {
            Ok(_) => panic!("missing file accepted"),
            Err(error) => error.to_string(),
        };
        assert!(error.contains("Connection file not found"));
        assert!(!error.contains("os error 2"));
    }
    #[test]
    fn joining_never_recommends_server_and_repair_keeps_owned_components() {
        assert!(!recommended(Intent::Join, &[]).contains(&Product::Server));
        assert_eq!(
            recommended(Intent::Repair, &[Product::Cli]),
            vec![Product::Cli]
        );
        assert_eq!(next_step(Product::Desktop, true).state, "needs-setup");
        assert_eq!(next_step(Product::Desktop, false).state, "not-installed");
    }
    #[test]
    fn progress_never_turns_an_uninstalled_package_ready_and_survives_resume() {
        let root = std::env::temp_dir().join(format!("127v-progress-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("setup-checklist.json"), "[\"desktop\",\"cli\"]").unwrap();
        save_progress(
            &root,
            &[
                next_step(Product::Desktop, true),
                next_step(Product::Cli, false),
            ],
        )
        .unwrap();
        let value: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("next-steps.json")).unwrap()).unwrap();
        assert_eq!(value["steps"][0]["state"], "ready");
        assert!(
            value["steps"][0]["readinessBasis"]
                .as_str()
                .unwrap()
                .starts_with("user-confirmed")
        );
        assert_eq!(value["steps"][1]["state"], "not-installed");
        fs::remove_file(root.join("setup-checklist.json")).unwrap();
        fs::remove_file(root.join("next-steps.json")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
