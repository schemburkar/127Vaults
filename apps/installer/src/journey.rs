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

/// Correct a rejected input once. A failed or cancelled prompt exits immediately.
pub(crate) fn input_with_retry<T>(read: impl FnMut() -> Result<Result<T>>) -> Result<T> {
    input_with_retry_notice(read, |error| {
        cliclack::log::warning(format!("{error} You have one retry."))?;
        Ok(())
    })
}

pub(crate) fn prompt_text(
    prompt: &str,
    default: &str,
    validate: impl Fn(&str) -> std::result::Result<(), &'static str>,
) -> Result<String> {
    input_with_retry(|| {
        let value: String = cliclack::input(prompt)
            .default_input(default)
            .required(false)
            .interact()?;
        Ok(validate(&value).map(|()| value).map_err(Into::into))
    })
}

pub(crate) fn prompt_password(
    prompt: &str,
    validate: impl Fn(&str) -> std::result::Result<(), &'static str>,
) -> Result<String> {
    input_with_retry(|| {
        let value = cliclack::password(prompt).allow_empty().interact()?;
        Ok(validate(&value).map(|()| value).map_err(Into::into))
    })
}

fn input_with_retry_notice<T>(
    mut read: impl FnMut() -> Result<Result<T>>,
    notice: impl FnOnce(&dyn std::error::Error) -> Result<()>,
) -> Result<T> {
    match read()? {
        Ok(value) => Ok(value),
        Err(error) => {
            notice(error.as_ref())?;
            read()?.map_err(|error| {
                format!("{error} Restart the installer when you have the correct input.").into()
            })
        }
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
    pasted_local_path_for(input, home, windows)
}

/// Resolve paths copied from Finder, Terminal, or Explorer as data, not commands.
pub(crate) fn pasted_local_path_for(
    input: &str,
    home: Option<&Path>,
    windows: bool,
) -> Result<PathBuf> {
    let input = input.trim();
    if input.is_empty() || input.len() > 8192 || input.chars().any(char::is_control) {
        return Err("Paste one complete local file path".into());
    }
    if input.starts_with("http://") || input.starts_with("https://") {
        return Err("Use a local file path, not a web link".into());
    }
    if input.starts_with("file://") {
        let url = url::Url::parse(input)?;
        if url.host_str().is_some_and(|host| host != "localhost")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Use a local file path".into());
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
                (_, '\\') => value.push(chars.next().ok_or("Incomplete escaped file path")?),
                _ => value.push(ch),
            }
        }
        if quote.is_some() {
            return Err("Close the quotes around the file path".into());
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
    pub fn host(
        origin: &url::Url,
        installation_id: String,
        ca: &Path,
        fingerprint: &str,
    ) -> Result<Self> {
        let mut pem = String::new();
        fs::File::open(ca)?.take(16385).read_to_string(&mut pem)?;
        let value = Self {
            schema_version: 1,
            kind: "127vaults-server-connection".into(),
            server_name: "127Vaults private server".into(),
            server_url: origin.origin().ascii_serialization(),
            installation_id,
            ca_certificate: pem,
            ca_sha256: fingerprint.into(),
        };
        value.validate()?;
        Ok(value)
    }
    pub fn read(path: &Path) -> Result<Self> {
        let mut bytes = Vec::new();
        if path.to_string_lossy().starts_with("https:")
            || path.to_string_lossy().starts_with("http:")
        {
            return Err("A connection file path is required here. The client download link belongs in the following link prompt".into());
        }
        let metadata = fs::metadata(path).map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => "Connection file not found. Paste its full path or drag the downloaded .127vaults-server file here.".to_owned(),
            _ => format!("Cannot inspect the connection file: {error}. Check the file is accessible to your current account or ask your administrator for another copy."),
        })?;
        if !metadata.is_file() {
            return Err("The connection path must point to the downloaded .127vaults-server file. Select the file inside its download folder.".into());
        }
        if metadata.len() <= 32768 {
            fs::File::open(path)
                .and_then(|file| file.take(32769).read_to_end(&mut bytes))
                .map_err(|error| format!("Cannot read the connection file: {error}. Check permissions or copy the file to a readable folder."))?;
        }
        if metadata.len() > 32768 || bytes.len() > 32768 {
            return Err("Connection file exceeds 32 KiB. Ask your server administrator for a fresh .127vaults-server file.".into());
        }
        let value: Self = serde_json::from_slice(&bytes).map_err(|_| {
            "This file is not a readable .127vaults-server connection file. Ask your server administrator for a fresh copy."
        })?;
        value.validate().map_err(|_| {
            "The connection file contains invalid server identity or certificate information. Ask your server administrator to export a fresh copy."
        })?;
        Ok(value)
    }
    fn validate(&self) -> Result<()> {
        let value = self;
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
            || value.ca_certificate.len() > 16384
            || value.ca_certificate.contains("PRIVATE KEY")
            || hex::encode(Sha256::digest(value.ca_certificate.as_bytes())) != value.ca_sha256
        {
            return Err("Invalid public server connection file".into());
        }
        reqwest::Certificate::from_pem(value.ca_certificate.as_bytes())?;
        Ok(())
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
            Product::Server => "Check owner status with 127vaults-install --local-server setup.",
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
        let confirmed = step.component != Product::Server.name() && step.package_state == "installed" && ready.contains(&step.component);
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
    if product != Product::Server && installed && ready.iter().any(|name| name == product.name()) {
        step.state = "ready";
        step.readiness_basis = "user-confirmed; check current client status";
    }
    step
}

pub fn server_step(required: Option<bool>) -> NextStep {
    let mut step = next_step(Product::Server, true);
    step.readiness_basis = "verified local server";
    (step.state, step.action) = match required {
        Some(true) => (
            "First vault owner still needed",
            "Use Desktop with the connection file and owner code. For a new code run 127vaults-install --local-server setup.",
        ),
        Some(false) => (
            "Ready to sign in",
            "Sign in to Desktop with your existing vault account.",
        ),
        None => {
            step.readiness_basis = "not-checked";
            (
                "Server installed",
                "Could not verify first vault owner status. Check the local server and run 127vaults-install --local-server setup.",
            )
        }
    };
    step
}

pub fn review(root: &Path, products: &[Product], server: Option<NextStep>) -> Result<()> {
    let previous: Vec<String> = fs::read(root.join("setup-checklist.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let mut ready = Vec::new();
    for product in products {
        if *product == Product::Server {
            if let Some(step) = &server {
                cliclack::log::info(format!("{} · {}", step.state, step.action))?;
            }
            continue;
        }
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
            .filter(|p| **p != Product::Server)
            .map(|product| next_step(*product, true))
            .chain(server)
            .collect::<Vec<_>>(),
    )
}

pub const MAC_APP: &str = "installed/127Vaults Desktop.app";

/// Launch only the installed Desktop with a public file; never pass setup credentials.
pub fn launcher(root: &Path, desktop: &crate::Record) -> Result<PathBuf> {
    let _ = (root, desktop);
    #[cfg(windows)]
    let executable = {
        let output = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command",
            "$p=(Get-Item 'HKCU:\\Software\\127Vaults\\127Vaults Desktop' -ErrorAction Stop).GetValue(''); Join-Path $p 'vaults-desktop-poc.exe'"]).output()?;
        if !output.status.success() {
            return Err("Desktop installation not found; open it from your app launcher".into());
        }
        std::path::PathBuf::from(String::from_utf8(output.stdout)?.trim())
    };
    #[cfg(target_os = "macos")]
    let executable = {
        let app = desktop.directory.join(MAC_APP);
        verify_mac(&app)?;
        app
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let executable = root.join("127vaults-desktop.AppImage");
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::os::unix::fs::PermissionsExt;
        if executable.metadata()?.permissions().mode() & 0o111 == 0 {
            return Err("Desktop is not executable".into());
        }
    }
    if !executable.is_absolute() || (!cfg!(target_os = "macos") && !executable.is_file()) {
        return Err("Desktop launcher not found; open the installed Desktop app".into());
    }
    Ok(executable)
}

fn verify_mac(app: &Path) -> Result<()> {
    if !app.is_dir()
        || app.is_symlink()
        || !app.join("Contents/Info.plist").is_file()
        || !std::process::Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict"])
            .arg(app)
            .output()?
            .status
            .success()
    {
        return Err("Cannot verify Desktop bundle".into());
    }
    let binary = std::process::Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleExecutable", "raw", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .output()?;
    let name = std::str::from_utf8(&binary.stdout)?.trim();
    if !binary.status.success() || Path::new(name).file_name() != Some(name.as_ref()) {
        return Err("Invalid Desktop executable".into());
    }
    let file = app.join("Contents/MacOS").join(name);
    if !file.is_file() || file.is_symlink() {
        return Err("Missing Desktop executable".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if file.metadata()?.permissions().mode() & 0o111 == 0 {
            return Err("Desktop is not executable".into());
        }
    }
    Ok(())
}

pub fn install_mac(package: &Path, digest: &str) -> Result<()> {
    let dir = package.parent().ok_or("Missing package directory")?;
    if crate::transport::file_hash(package)? != digest {
        return Err("Desktop archive changed".into());
    }
    if package.extension().is_none_or(|ext| ext != "zip") {
        return Err("Manual disk image installation required".into());
    }
    let staging = dir.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&staging)?;
    let installed = dir.join("installed");
    let result = (|| -> Result<()> {
        if !std::process::Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .arg(package)
            .arg(&staging)
            .output()?
            .status
            .success()
        {
            return Err("Desktop extraction failed".into());
        }
        let app = staging.join("127Vaults Desktop.app");
        verify_mac(&app)?;
        if installed.exists() {
            if installed.is_symlink()
                || !std::process::Command::new("/usr/bin/diff")
                    .arg("-qr")
                    .arg(&app)
                    .arg(installed.join("127Vaults Desktop.app"))
                    .output()?
                    .status
                    .success()
            {
                return Err("Installed Desktop differs from verified package".into());
            }
        } else {
            fs::rename(&staging, &installed)?;
        }
        Ok(())
    })();
    if staging.exists() {
        fs::remove_dir_all(staging)?;
    }
    result
}

pub fn open_desktop(root: &Path, executable: &Path, with_connection: bool) -> Result<()> {
    let mut command =
        desktop_command(root, executable, with_connection, cfg!(target_os = "macos"))?;
    if cfg!(target_os = "macos") {
        if !command.output()?.status.success() {
            return Err("Desktop could not open".into());
        }
    } else {
        command.spawn()?;
    }
    Ok(())
}

fn desktop_command(
    root: &Path,
    executable: &Path,
    with_connection: bool,
    mac: bool,
) -> Result<std::process::Command> {
    let mut command = if mac {
        let mut open = std::process::Command::new("/usr/bin/open");
        open.arg("-n").arg(executable).arg("--args");
        open
    } else {
        std::process::Command::new(executable)
    };
    let file = root.join("server-connection.127vaults-server");
    if with_connection {
        Connection::read(&file)?;
        command.arg("--connection-file").arg(file);
    }
    Ok(command)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_input_gets_one_retry_and_cancel_exits_immediately() {
        for succeeds in [true, false] {
            let mut attempts = 0;
            let mut notices = 0;
            let result = input_with_retry_notice(
                || {
                    attempts += 1;
                    Ok(if attempts == 2 && succeeds {
                        Ok("corrected")
                    } else {
                        Err("Use a connection file".into())
                    })
                },
                |error| {
                    notices += 1;
                    assert_eq!(error.to_string(), "Use a connection file");
                    Ok(())
                },
            );
            assert_eq!(attempts, 2);
            assert_eq!(notices, 1);
            if succeeds {
                assert_eq!(result.unwrap(), "corrected");
            } else {
                assert!(
                    result
                        .unwrap_err()
                        .to_string()
                        .contains("Restart the installer")
                );
            }
        }
        let cancelled = input_with_retry_notice::<()>(
            || Err("Cancelled".into()),
            |_| panic!("Cancellation must not offer a retry"),
        );
        assert_eq!(cancelled.unwrap_err().to_string(), "Cancelled");
    }
    #[test]
    fn mac_handoff_requires_bundle_and_passes_only_public_connection() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let app = root.join("installed/127Vaults Desktop.app");
        assert!(verify_mac(&app).is_err());
        assert!(desktop_command(&root, &app, true, true).is_err());
        let certificate = std::process::Command::new("node")
            .args([
                "-e",
                "process.stdout.write(require('tls').rootCertificates[0])",
            ])
            .output()
            .unwrap();
        let ca = root.join("public.crt");
        fs::write(&ca, certificate.stdout).unwrap();
        let hash = crate::transport::file_hash(&ca).unwrap();
        let origin = url::Url::parse("https://127.0.0.1:12780/").unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let file = Connection::host(&origin, id.clone(), &ca, &hash)
            .unwrap()
            .save(&root)
            .unwrap();
        assert_eq!(Connection::read(&file).unwrap().installation_id, id);
        let command = desktop_command(&root, &app, true, true).unwrap();
        assert_eq!(command.get_program(), "/usr/bin/open");
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [
                "-n".as_ref(),
                app.as_os_str(),
                "--args".as_ref(),
                "--connection-file".as_ref(),
                file.as_os_str()
            ]
        );
        fs::write(&file, b"{}").unwrap();
        assert!(desktop_command(&root, &app, true, true).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn live_server_status_overrides_old_checklist() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        fs::write(root.join("setup-checklist.json"), r#"["server"]"#).unwrap();
        for (required, label) in [
            (Some(true), "First vault owner still needed"),
            (Some(false), "Ready to sign in"),
            (None, "Server installed"),
        ] {
            save_progress(&root, &[server_step(required)]).unwrap();
            let receipt = fs::read_to_string(root.join("next-steps.json")).unwrap();
            assert!(!receipt.contains("127V-B1-"));
            let json: serde_json::Value = serde_json::from_str(&receipt).unwrap();
            assert_eq!(json["steps"][0]["state"], label);
        }
        fs::remove_dir_all(root).unwrap();
    }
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
