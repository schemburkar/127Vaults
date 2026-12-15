#![allow(clippy::case_sensitive_file_extension_comparisons)]
mod archive;
mod backups;
mod browser_trust;
mod cli;
mod discovery;
mod enrollment_email;
mod extension_setup;
mod journey;
#[allow(dead_code)] // Shared namespace contract also exposes client-only operations.
#[path = "../../cli/src/namespace.rs"]
mod namespace;
mod prerequisites;
mod transport;

use atomic_write_file::AtomicWriteFile;
use clap::Parser;
use discovery::BoundedOutput;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{IsTerminal, Write},
    path::{Path, PathBuf},
    process::Command,
};
use vaults_installer::{Artifact, Invitation, Product, Result, select_artifact};

#[derive(Clone, Copy, Eq, PartialEq, clap::ValueEnum)]
enum LocalServerAction {
    Setup,
    Status,
    Start,
    Tailscale,
    HomeNetwork,
    ThisComputer,
}

#[derive(Parser)]
#[allow(clippy::struct_excessive_bools)] // Independent command-line switches.
#[command(
    name = "127vaults-install",
    version = vaults_installer::PACKAGE_VERSION,
    about = "Install and manage your licensed 127Vaults apps",
    after_help = include_str!("cli-help.txt")
)]
struct Args {
    #[command(subcommand)]
    command: Option<cli::InstallCommand>,
    /// Read versioned nonsecret JSON settings (CLI options take precedence).
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    /// Server access mode. Existing servers use the server network command.
    #[arg(long, value_enum, global = true)]
    network: Option<cli::Network>,
    /// Show advanced options, configuration fields, and compatibility flags.
    #[arg(long, global = true)]
    help_advanced: bool,
    /// Manage an installed server locally without a Manage setup link.
    #[arg(hide = true, global = true, long, value_enum, conflicts_with_all = ["invitation", "from"])]
    local_server: Option<LocalServerAction>,
    /// Review the local remaining-setup checklist without a setup link.
    #[arg(hide = true, global = true, long)]
    review_setup: bool,
    /// Set up a server, join one, or update/repair installed components.
    #[arg(hide = true, global = true, long, value_enum)]
    intent: Option<journey::Intent>,
    /// Public server connection file shared by your administrator.
    #[arg(global = true, long)]
    connection_file: Option<PathBuf>,
    /// Private setup link from Manage. Prefer `VAULTS_INSTALL_SETUP_LINK` to avoid shell history.
    #[arg(
        hide = true,
        global = true,
        long = "setup-link",
        visible_alias = "invitation",
        value_name = "SETUP_LINK",
        env = "VAULTS_INSTALL_SETUP_LINK",
        hide_env_values = true
    )]
    invitation: Option<String>,
    #[arg(global = true, long, value_enum, value_delimiter = ',')]
    components: Vec<Product>,
    /// Installation state, packages and private Node runtime live here.
    #[arg(hide = true, global = true, long)]
    directory: Option<PathBuf>,
    /// Adopt an existing extracted server installation, preserving its identity.
    #[arg(hide = true, global = true, long)]
    from: Option<PathBuf>,
    #[arg(hide = true, global = true, long, value_parser = ["podman", "docker"])]
    engine: Option<String>,
    #[arg(hide = true, global = true, long)]
    compose_provider: Option<PathBuf>,
    /// Private LAN IPv4 address for a fresh server (default: loopback).
    #[arg(global = true, long = "address", alias = "endpoint")]
    endpoint: Option<String>,
    /// Exact custom DNS name, with private-CA TLS (requires a newer server bundle).
    #[arg(hide = true, global = true, long)]
    hostname: Option<String>,
    #[arg(hide = true, global = true, long, conflicts_with = "endpoint")]
    tailscale: bool,
    /// Existing protected 32-byte backup key; required for server upgrades.
    #[arg(hide = true, global = true, long)]
    backup_key_file: Option<PathBuf>,
    /// New backup directory outside both bundles; required for upgrades.
    #[arg(hide = true, global = true, long)]
    backup_dir: Option<PathBuf>,
    #[arg(hide = true, global = true, long)]
    no_install_prerequisites: bool,
    /// Resolve eligible artifacts and planned changes without installing anything.
    #[arg(global = true, long = "dry-run", alias = "plan")]
    plan: bool,
    /// Accept the install plan and licence activation; requires explicit components.
    #[arg(global = true, long)]
    yes: bool,
    /// HTTPS address of the existing server for PWA setup on a client machine.
    #[arg(hide = true, global = true, long)]
    server_url: Option<String>,
    /// IDs shown by Chrome/Edge after loading the extension (comma-separated).
    #[arg(hide = true, global = true, long, value_delimiter = ',', value_parser = extension_setup::parse_id)]
    extension_ids: Vec<String>,
    /// Installed native connector executable, if it cannot be found automatically.
    #[arg(hide = true, global = true, long)]
    extension_host: Option<PathBuf>,
    /// List published local servers without a setup link or installation changes.
    #[arg(hide = true, global = true, long)]
    discover: bool,
    /// Update an already licensed server without activating/downloading a trial license.
    #[arg(hide = true, global = true, long)]
    keep_existing_license: bool,
    /// Retired compatibility flag: replace the server in Manage, then run normal setup.
    #[arg(global = true, long = "replace-lost-server", alias = "prepare-replacement", hide = true, conflicts_with_all = ["keep_existing_license", "from", "local_server", "discover", "plan", "review_setup"])]
    prepare_replacement: bool,
    #[arg(skip)]
    expected_license: Option<serde_json::Value>,
}

#[derive(Default, Serialize, Deserialize)]
struct State {
    format: u8,
    records: Vec<Record>,
    #[serde(default)]
    selected_products: Vec<Product>,
    #[serde(default)]
    pending_upgrade: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    preserved_server_setups: Vec<Record>,
}
#[derive(Serialize, Deserialize)]
struct Record {
    product: Product,
    digest: String,
    directory: PathBuf,
    complete: bool,
    engine: Option<String>,
    provider: Option<PathBuf>,
}
impl State {
    fn load(root: &Path) -> Result<Self> {
        let path = root.join("installation.json");
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    format: 1,
                    records: vec![],
                    selected_products: vec![],
                    pending_upgrade: None,
                    preserved_server_setups: vec![],
                });
            }
            Err(error) => return Err(format!("Cannot read {}: {error}. Use the original installer state folder and check its read permissions.", path.display()).into()),
        };
        let state: Self = serde_json::from_slice(&bytes).map_err(|error| {
            format!("Installer state in {} is unreadable: {error}. Preserve the folder and restore its matching installation.json from backup or contact support.", path.display())
        })?;

        if state.format != 1 {
            return Err("Unsupported installer state format. Use the installer version that last managed this folder, or contact support before editing installation.json.".into());
        }
        Ok(state)
    }
    fn save(&self, root: &Path) -> Result<()> {
        self.write_state(root).map_err(|error| {
            format!("Could not save installation state in {}: {error}. Check free disk space and write permissions. If setup had already changed a server or app, check its status before rerunning.", root.display()).into()
        })
    }
    fn write_state(&self, root: &Path) -> Result<()> {
        let mut file = AtomicWriteFile::open(root.join("installation.json"))?;
        file.write_all(&serde_json::to_vec_pretty(self)?)?;
        file.commit()?;
        let products = if self.selected_products.is_empty() {
            self.records
                .iter()
                .map(|record| record.product)
                .collect::<Vec<_>>()
        } else {
            self.selected_products.clone()
        };
        journey::save_progress(
            root,
            &products
                .iter()
                .map(|product| {
                    journey::next_step(
                        *product,
                        self.records
                            .iter()
                            .any(|record| record.product == *product && record.complete),
                    )
                })
                .collect::<Vec<_>>(),
        )
    }
    fn record(&mut self, record: Record) {
        self.records.retain(|r| r.product != record.product);
        self.records.push(record);
    }
}
struct Lock(PathBuf);
impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Release {
    protocol_version: u8,
    artifacts: Vec<Artifact>,
    source_revision: String,
    installation_id: Option<String>,
    #[serde(default)]
    subscription: bool,
    #[serde(default)]
    license_expires_at: Option<String>,
    #[serde(default)]
    retired_installation_ids: Vec<String>,
}

fn valid_release_metadata(release: &Release) -> bool {
    release.protocol_version == 1
        && matches!(release.source_revision.len(), 40 | 64)
        && release
            .source_revision
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
        && release
            .installation_id
            .iter()
            .chain(&release.retired_installation_ids)
            .all(|id| uuid::Uuid::parse_str(id).is_ok())
}

fn validate_package_options(args: &Args) -> Result<()> {
    let server = args.components.contains(&Product::Server);
    let extension = args.components.contains(&Product::Extension);
    if !server
        && (args.backup_dir.is_some()
            || args.backup_key_file.is_some()
            || args.compose_provider.is_some()
            || args.engine.is_some()
            || args.endpoint.is_some()
            || args.hostname.is_some()
            || args.tailscale
            || args.network.is_some())
    {
        return Err("Engine, network and backup options require the Server component. Remove them from the client install command or its settings file.".into());
    }
    if !extension && (!args.extension_ids.is_empty() || args.extension_host.is_some()) {
        return Err("Extension IDs and connector paths require the Extension component. Select extension or omit those options.".into());
    }
    if args.components.contains(&Product::Pwa) {
        if let Some(value) = &args.server_url {
            let origin = url::Url::parse(value).ok().filter(|url| {
                url.scheme() == "https"
                    && url.host().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
            });
            if origin.is_none() {
                return Err("Invalid PWA URL. Copy the HTTPS vault address from the server administrator and use --server-url without credentials.".into());
            }
        } else if !server {
            return Err("Client-only PWA setup requires --server-url with the HTTPS vault address or a .127vaults-server connection file from your administrator.".into());
        }
    }
    Ok(())
}

fn validate_network_selection(args: &Args, state: &State) -> Result<()> {
    if let Some(hostname) = &args.hostname {
        let valid = hostname.len() <= 253
            && hostname.contains('.')
            && !hostname.ends_with(".local")
            && !hostname.ends_with(".localhost")
            && hostname.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            });
        if !valid
            || (!args.tailscale
                && args
                    .endpoint
                    .as_deref()
                    .is_none_or(|e| matches!(e, "localhost" | "127.0.0.1")))
        {
            return Err("Use an exact lowercase DNS hostname with --address PRIVATE-IP or --network tailscale; .local/.localhost aliases are unsupported".into());
        }
    }
    if let Some(endpoint) = &args.endpoint {
        let private = endpoint == "localhost"
            || endpoint.parse::<std::net::Ipv4Addr>().is_ok_and(|address| {
                address == std::net::Ipv4Addr::LOCALHOST || address.is_private()
            });
        if !private {
            return Err("Use localhost, 127.0.0.1 or a private LAN IPv4 endpoint. Use --network tailscale for native tailnet discovery".into());
        }
    }
    if args.endpoint.is_none() && !args.tailscale && args.hostname.is_none() {
        return Ok(());
    }
    if !args.components.contains(&Product::Server) {
        return Err("--address and network options apply only to server installations".into());
    }
    let existing = state
        .records
        .iter()
        .find(|record| record.product == Product::Server);
    let directory = args
        .from
        .as_ref()
        .or(existing.map(|record| &record.directory));
    if let Some(directory) = directory.filter(|path| path.join(".env").exists()) {
        let config = fs::read_to_string(directory.join(".env"))?;
        let endpoint = config
            .lines()
            .find_map(|line| line.strip_prefix("VAULTS_ENDPOINT_HOST="));
        let address = config
            .lines()
            .find_map(|line| line.strip_prefix("VAULTS_NETWORK_ADDRESS="))
            .or(endpoint);
        let tailnet = config
            .lines()
            .any(|line| line == "VAULTS_ACCESS_MODE=tailscale");
        if (args.tailscale && !tailnet)
            || args
                .endpoint
                .as_deref()
                .is_some_and(|requested| Some(requested) != address)
            || args
                .hostname
                .as_deref()
                .is_some_and(|requested| Some(requested) != endpoint)
        {
            return Err("Existing server network settings are preserved. Use server network local|lan|tailscale to add access; omit new network flags when updating packages".into());
        }
    }
    Ok(())
}

fn lock_installation(root: &Path) -> Result<Lock> {
    let path = root.join("installer.lock");
    let mut file = OpenOptions::new().write(true).create_new(true).open(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            format!("Installer lock exists at {}. Wait for the other installer to finish. If the recorded process has exited, inspect the interrupted installation before removing the stale lock.", path.display())
        } else {
            format!("Cannot create the installer lock at {}: {error}. Check the state folder path and write permissions, then retry.", path.display())
        }
    })?;
    let lock = Lock(path);
    let written = writeln!(file, "{}", std::process::id());
    drop(file);
    written.map_err(recovery("Writing the installer lock", CHECK_STORAGE))?;
    Ok(lock)
}

fn setup_invitation(value: &str, joining: bool, installing_server: bool) -> Result<Invitation> {
    let invitation = Invitation::parse(value.trim()).map_err(|_| {
        if joining {
            "Invalid client download link. Ask your server administrator for the complete joining link."
        } else {
            "Invalid setup link. Open Manage → Downloads and license and copy the complete setup link."
        }
    })?;
    if joining && !invitation.client_only {
        return Err("This is a Manage setup link. Ask your server administrator for the separate client-only joining link.".into());
    }
    if installing_server && invitation.client_only {
        return Err("This joining link downloads clients only. For Server, copy the setup link from Manage → Downloads and license.".into());
    }
    Ok(invitation)
}

fn recovery<'a, E: std::fmt::Display>(
    step: &'a str,
    next: &'a str,
) -> impl FnOnce(E) -> String + 'a {
    move |error| format!("{step} failed: {error}. {next}")
}

const CHECK_STORAGE: &str =
    "Check free disk space and access to the installer folder, then rerun with the same selection.";
const RESUME_LOCAL: &str = "Open Local server settings, check the recorded server status, then choose Check local setup to resume.";
const CHECK_ENGINE: &str = "Start the original Docker or Podman engine, check the server and database logs, then retry from Local server settings.";

fn main() {
    if let Err(error) = execute(cli::parse()) {
        let _ = cliclack::outro_cancel(error.to_string());
        std::process::exit(1);
    }
}

#[allow(clippy::too_many_lines)] // Sequential orchestration; helpers own side effects.
fn execute(mut args: Args) -> Result<()> {
    if args.help_advanced {
        return cli::advanced_help();
    }
    cli::resolve(&mut args)?;
    if args.prepare_replacement {
        return Err("Server replacement is managed in Manage → Downloads and setup → Replace server. Confirm retirement there, generate a setup link, then run this installer normally without a replacement argument".into());
    }
    let namespace = namespace::Namespace::current()?;
    if !namespace.production() {
        let root = args
            .directory
            .clone()
            .unwrap_or(namespace.root()?.join("installer"));
        namespace.validate_profile(&root)?;
        if let Some(source) = &args.from {
            namespace.validate_profile(source)?;
        }
        // Development installation must use namespace-labelled artifacts. Public catalogue artifacts are production builds.
        return Err("Development/test installer catalogue is not configured; use namespace-labelled local packages. No installation changed".into());
    }
    if let Some(path) = &args.directory {
        namespace.validate_profile(path)?;
    }
    if let Some(path) = &args.from {
        namespace.validate_profile(path)?;
    }
    if args.review_setup {
        if !std::io::stdin().is_terminal() {
            return Err("Checklist review requires an interactive terminal".into());
        }
        let root = args
            .directory
            .clone()
            .or_else(|| {
                dirs::data_local_dir()
                    .map(|path| active_installer_root(path.join("127Vaults/installer")))
            })
            .ok_or("Local installation directory unavailable")?;
        if root.join("installer.lock").exists() {
            return Err("Finish the running installation before reviewing its checklist".into());
        }
        let state = State::load(&root)?;
        if state.records.is_empty() {
            return Err("No installed components recorded here; use --directory with the original installer state location".into());
        }
        return journey::review(
            &root,
            &state
                .records
                .iter()
                .filter(|record| record.complete)
                .map(|record| record.product)
                .collect::<Vec<_>>(),
            checked_server(&state),
        );
    }
    if args.discover {
        if args.plan {
            println!(
                "Preview: list published local servers. No changes made; container engines were not contacted."
            );
            return Ok(());
        }
        println!(
            "{}",
            serde_json::to_string_pretty(&discover_servers(args.engine.as_deref())?)?
        );
        return Ok(());
    }
    cliclack::intro("127Vaults · Setup")?;
    let interactive = std::io::stdin().is_terminal() && std::io::stdout().is_terminal();
    if let Some(action) = args.local_server {
        cli::complete_network_address(&mut args, interactive)?;
        return manage_local_server(&mut args, action, interactive);
    }
    if interactive
        && !args.yes
        && !args.plan
        && args.intent.is_none()
        && args.components.is_empty()
        && args.from.is_none()
        && local_installer_root(&args)
            .and_then(|root| State::load(&root))?
            .records
            .iter()
            .any(|record| record.product == Product::Server && record.complete)
        && args.network.is_none()
        && args.endpoint.is_none()
        && !args.tailscale
    {
        let task = cliclack::select("A server is installed here. What would you like to do?")
            .item(
                "manage",
                "Local server settings",
                "Status, startup, local accounts or network access; no setup link",
            )
            .item(
                "install",
                "Install apps",
                "Download additional packages using a Manage setup link",
            )
            .item(
                "join",
                "Connect to a server",
                "Use a connection file and client download link",
            )
            .item(
                "update",
                "Update installed apps",
                "Preserve the server identity, data and licence",
            )
            .interact()?;
        args.intent = match task {
            "install" => Some(journey::Intent::Host),
            "join" => Some(journey::Intent::Join),
            "update" => Some(journey::Intent::Repair),
            _ => None,
        };
        if task == "manage" {
            let action = cliclack::select("What would you like to do?")
                .item(
                    LocalServerAction::Setup,
                    "Check local setup",
                    "Admin access, certificate trust, first owner and additional users",
                )
                .item(
                    LocalServerAction::Status,
                    "Check server status",
                    "Check the local server and license",
                )
                .item(
                    LocalServerAction::Start,
                    "Start server",
                    "Start the recorded server with its existing license",
                )
                .item(
                    LocalServerAction::ThisComputer,
                    "Add access on this computer",
                    "Retain existing network access",
                )
                .item(
                    LocalServerAction::HomeNetwork,
                    "Add home network access",
                    "Use this server's private IPv4 address; retain existing access",
                )
                .item(
                    LocalServerAction::Tailscale,
                    "Add Tailscale access",
                    "Host Tailscale must be installed and signed in; retain existing access",
                )
                .interact()?;
            if matches!(action, LocalServerAction::HomeNetwork) {
                args.network = Some(cli::Network::Lan);
            }
            cli::complete_network_address(&mut args, interactive)?;
            return manage_local_server(&mut args, action, interactive);
        }
    }
    let apple_silicon = cfg!(all(target_os = "macos", target_arch = "aarch64"));
    if args.components.is_empty() {
        if args.yes || !interactive {
            return Err(
                "Specify --components server,desktop,extension,cli,pwa for noninteractive use"
                    .into(),
            );
        }
        let intent = match args.intent {
            Some(value) => value,
            None if apple_silicon => journey::Intent::Join,
            None => cliclack::select("What would you like to do?")
                .item(
                    journey::Intent::Host,
                    "Set up my server",
                    "I run the private server",
                )
                .item(
                    journey::Intent::Join,
                    "Install client apps / join an existing server",
                    "Use a connection file, then a separate client download link",
                )
                .item(
                    journey::Intent::Repair,
                    "Update or repair",
                    "Keep my existing identity and data",
                )
                .interact()?,
        };
        args.intent = Some(intent);
        let existing_root = args.directory.clone().or_else(|| {
            dirs::data_local_dir().map(|p| active_installer_root(p.join("127Vaults/installer")))
        });
        let existing = existing_root
            .map(|p| State::load(&p))
            .transpose()?
            .unwrap_or_default()
            .records
            .iter()
            .map(|r| r.product)
            .collect::<Vec<_>>();
        let selection = cliclack::multiselect("Recommended apps — adjust if needed");
        let selection = if apple_silicon || intent == journey::Intent::Join {
            selection
        } else {
            selection.item(
                Product::Server,
                "Server",
                "Private server, database and web app",
            )
        };
        let selection = selection
            .item(Product::Desktop, "Desktop", "Native vault client")
            .item(
                Product::Extension,
                "Browser extension",
                "Install extension and connect it to Desktop or CLI",
            );
        let selection = if apple_silicon {
            selection
        } else {
            selection.item(Product::Cli, "CLI", "Terminal client and native connector")
        };
        let mut recommended = journey::recommended(intent, &existing);
        if apple_silicon {
            recommended.retain(|product| !matches!(product, Product::Server | Product::Cli));
        }
        args.components = selection
            .item(
                Product::Pwa,
                "PWA",
                "Install the server web app through your browser",
            )
            .initial_values(recommended)
            .interact()?;
    }
    if apple_silicon
        && (args.components.contains(&Product::Server) || args.components.contains(&Product::Cli))
    {
        return Err("On Apple Silicon, use the installer to connect Desktop to an existing server. The server and standalone CLI require a supported host.".into());
    }
    if args.intent == Some(journey::Intent::Join) && args.components.contains(&Product::Server) {
        return Err("Joining does not install a server. Choose Set up my server instead.".into());
    }
    let connection = if interactive
        && !args.yes
        && (args.intent == Some(journey::Intent::Join) || args.connection_file.is_some())
    {
        let mut supplied = args.connection_file.take();
        if supplied.is_none() {
            cliclack::note(
                "Two separate inputs",
                "First paste the full path to the downloaded .127vaults-server file or drag it here. Then paste the separate client download link.",
            )?;
        }
        Some(journey::input_with_retry(|| {
            if let Some(path) = supplied.take() {
                return Ok(journey::Connection::read(&path));
            }
            let path: String = cliclack::input("Connection file path (.127vaults-server)")
                .required(false)
                .interact()?;
            Ok(journey::connection_path(&path, dirs::home_dir().as_deref())
                .and_then(|path| journey::Connection::read(&path)))
        })?)
    } else {
        args.connection_file
            .as_deref()
            .map(journey::Connection::read)
            .transpose()?
    };
    if args.intent == Some(journey::Intent::Join) && connection.is_none() {
        return Err("Joining requires --connection-file with the downloaded .127vaults-server file. Your private client download link is a separate input".into());
    }
    if let Some(value) = &connection {
        args.server_url = Some(value.server_url.clone());
        cliclack::log::info(format!(
            "Server: {} · {}. Desktop will ask you to confirm this identity before trusting it.",
            value.server_name, value.server_url
        ))?;
    }
    args.components.sort_by_key(|p| match p {
        Product::Server => 0,
        Product::Desktop => 1,
        Product::Cli => 2,
        Product::Extension => 3,
        Product::Pwa => 4,
    });
    args.components.dedup();
    if args.from.is_some() && !args.components.contains(&Product::Server) {
        return Err("--from applies to server installations; include --components server".into());
    }
    if args.keep_existing_license && !args.components.contains(&Product::Server) {
        return Err("--keep-existing-license requires an existing server selection".into());
    }
    validate_package_options(&args)?;
    let joining = args.intent == Some(journey::Intent::Join);
    let installing_server = args.components.contains(&Product::Server);
    let prompt = if joining {
        "Paste the client-only joining link from your administrator"
    } else {
        "Paste your setup link from Manage (Downloads and license)"
    };
    let mut supplied = args
        .invitation
        .take()
        .or_else(|| std::env::var("VAULTS_INSTALL_INVITATION").ok());
    let invitation = if interactive && !args.yes {
        journey::input_with_retry(|| {
            let value = match supplied.take() {
                Some(value) => value,
                None => cliclack::password(prompt).allow_empty().interact()?,
            };
            Ok(setup_invitation(&value, joining, installing_server))
        })?
    } else {
        let value = supplied.ok_or(if joining {
            "Ask your server administrator for the client download link, then provide VAULTS_INSTALL_SETUP_LINK or --setup-link."
        } else {
            "Copy the setup link from Manage → Downloads and license, then provide VAULTS_INSTALL_SETUP_LINK or --setup-link."
        })?;
        setup_invitation(&value, joining, installing_server)?
    };
    // Validate entitlement before inspecting or choosing any existing installation.
    let setup_id = hex::encode(Sha256::digest(
        format!(
            "127Vaults installer setup state v1\0{}:{}",
            invitation.id, invitation.token
        )
        .as_bytes(),
    ));
    let api = transport::Api::new(invitation).map_err(recovery(
        "Initializing the secure download client",
        "Use the current installer from Manage or your administrator. If it still fails, contact support with the installer version.",
    ))?;
    let release: Release = api.release()?;
    if !valid_release_metadata(&release) {
        return Err("The private download service returned incompatible release metadata. Download the current installer and rerun with the same link. If it still fails, contact support with the installer version.".into());
    }
    let root = args.directory.clone().unwrap_or(
        dirs::data_local_dir()
            .ok_or("Cannot locate local data directory")?
            .join("127Vaults/installer"),
    );
    let base_root = std::path::absolute(root)?;
    let fresh_link = release.installation_id.is_none()
        && args.components.contains(&Product::Server)
        && args.from.is_none()
        && !args.keep_existing_license;
    let root = setup_root(&base_root, &setup_id, fresh_link, args.directory.is_none());
    if fresh_link && root != base_root && !root.join("installation.json").is_file() {
        if interactive && !args.yes && !cliclack::confirm(
            "This link permits a fresh server. Install separately and preserve the previous installation?"
        ).initial_value(true).interact()? {
            return Err("Fresh setup cancelled; previous installation preserved".into());
        }
        cliclack::log::info(format!(
            "Separate fresh setup: {}. Previous state, identity and volumes are preserved",
            root.display()
        ))?;
    }
    let initial_state = fs::read(root.join("installation.json")).ok();
    let mut state = State::load(&root)?;
    if let Some(path) = &state.pending_upgrade {
        return Err(format!("Interrupted upgrade needs recovery. Inspect {} and the previous server; reconcile installation.json only after verifying identity, data, license and health", path.display()).into());
    }
    let mut resume_running_server = false;
    if args.components.contains(&Product::Server) && args.from.is_none() {
        if fresh_link
            && !state
                .records
                .iter()
                .any(|r| r.product == Product::Server && r.complete)
        {
            let servers = discover_servers(args.engine.as_deref())?;
            resume_running_server = running_staged_server(&state, &servers);
            if resume_running_server {
                cliclack::log::info(
                    "The server from this interrupted setup is already running. Setup will resume with its existing identity.",
                )?;
            } else {
                if !servers.is_empty() {
                    let conflicts = servers
                        .iter()
                        .map(|server| {
                            format!(
                                "{} project {} at {}",
                                server.engine,
                                server.project,
                                server.directory.display()
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    return Err(format!("An existing server occupies port 12780:\n{conflicts}\nTo keep using it, open Local server settings or Update installed apps. For separate setup, use the listed server's original launcher to stop it, then rerun with this fresh setup link.").into());
                }
                discovery::check_fresh_port(args.endpoint.as_deref(), args.tailscale)?;
            }
        } else {
            reconcile_server(&mut args, &mut state)?;
        }
    }
    if interactive
        && !args.yes
        && !args.plan
        && args.components.contains(&Product::Server)
        && args.from.is_none()
        && args.endpoint.is_none()
        && !args.tailscale
        && args.hostname.is_none()
        && !state.records.iter().any(|record| {
            record.product == Product::Server
                && (record.complete || record.directory.join(".env").exists())
        })
    {
        choose_server_network(&mut args)?;
    }
    cli::complete_network_address(&mut args, interactive)?;
    validate_network_selection(&args, &state)?;
    if let Some(path) = &args.compose_provider {
        args.compose_provider = Some(fs::canonicalize(path).map_err(recovery(
            "Finding the Compose provider",
            "Set --compose-provider to the installed Podman Compose executable, or omit it to use the default.",
        ))?);
    }
    if let Some(from) = &args.from {
        if args.engine.is_none() {
            return Err("Adopting an existing server requires --engine podman|docker to preserve its engine".into());
        }
        if state
            .records
            .iter()
            .any(|r| r.product == Product::Server && r.complete)
        {
            return Err(
                "This installer already tracks a server here. To update it, start the recorded server and rerun without --from. To manage or check it, choose Local server settings.".into(),
            );
        }
        let from = fs::canonicalize(from).map_err(recovery(
            "Finding the source server bundle",
            "Set --from to the original initialized bundle containing install.mjs and .env.",
        ))?;
        if !from.join(".env").is_file() || !from.join("install.mjs").is_file() {
            return Err("--from must be an existing initialized server bundle".into());
        }
        state.record(Record {
            product: Product::Server,
            digest: String::new(),
            directory: from,
            complete: true,
            engine: args.engine.clone(),
            provider: args.compose_provider.clone(),
        });
    }
    let recorded_engine = state
        .records
        .iter()
        .find(|r| r.product == Product::Server)
        .and_then(|r| r.engine.as_ref());
    if let (Some(old), Some(new)) = (recorded_engine, &args.engine)
        && old != new
    {
        return Err(
            "This server uses a different container engine. Omit --engine or select the original engine. Move it to a different engine through a separate migration.".into(),
        );
    }
    // Refuse a stopped existing installation before requesting release metadata,
    // downloading packages, preparing recovery keys or recording a pending upgrade.
    if args.components.contains(&Product::Server)
        && let Some(record) = state
            .records
            .iter()
            .find(|r| r.product == Product::Server && r.complete)
    {
        discovery::check_existing_runtime(
            &record.directory,
            record.engine.as_deref().unwrap_or_default(),
        )?;
    }
    if args.components.contains(&Product::Server) {
        let binding = verify_invitation_binding(
            &state,
            release.installation_id.as_deref(),
            discovery::installation_identity,
        );
        if !release.retired_installation_ids.is_empty()
            && let Some(record) = state
                .records
                .iter()
                .find(|record| record.product == Product::Server && record.complete)
        {
            let identity = discovery::installation_identity(
                &record.directory,
                record.engine.as_deref().unwrap_or_default(),
            )?;
            if release.retired_installation_ids.contains(&identity) {
                return Err("This computer still contains the retired server. Use a fresh or cleared installation; the installer will not erase the old server or reactivate its retired identity".into());
            }
        }
        if binding.is_err()
            && !state
                .records
                .iter()
                .any(|record| record.product == Product::Server && record.complete)
        {
            return Err("This licence is already assigned to a server. To replace a lost server, open Manage → Downloads and setup → Replace server first, then run ordinary setup with a new setup link".into());
        }
        if args.keep_existing_license || binding.is_err() {
            let record = state
                .records
                .iter()
                .find(|r| r.product == Product::Server && r.complete)
                .ok_or(
                    "Keeping an existing license requires a discovered/adopted initialized server",
                )?;
            let license = discovery::existing_license(
                &record.directory,
                record.engine.as_deref().unwrap_or_default(),
            )?;
            if !args.keep_existing_license {
                if !interactive || args.yes {
                    return Err("This setup link activates another installation. To use it only for authorized package downloads while retaining this server's active license, rerun with --keep-existing-license".into());
                }
                args.keep_existing_license = cliclack::confirm(format!(
                    "This machine already has an active {} license. Keep it and use the setup link only for package downloads? No trial activation or rebinding will occur.",
                    license["plan"].as_str().unwrap_or_default())).interact()?;
                if !args.keep_existing_license {
                    binding?;
                }
            }
            args.expected_license = Some(license);
            cliclack::log::info(
                "Keep this server's existing license. Package access uses the setup link; trial activation and license replacement are skipped",
            )?;
        } else {
            binding?;
            // Keep an already active license instead of reinstalling its signed sequence.
            if release.installation_id.is_some()
                && let Some(record) = state
                    .records
                    .iter()
                    .find(|r| r.product == Product::Server && r.complete)
                && let Ok(license) = discovery::existing_license(
                    &record.directory,
                    record.engine.as_deref().unwrap_or_default(),
                )
            {
                args.keep_existing_license = true;
                args.expected_license = Some(license);
                cliclack::log::info(
                    "Keep this server's existing license. This setup link already belongs to this installation; no activation or license replacement is needed",
                )?;
            }
        }
    }
    let mut selected = Vec::new();
    for &product in &args.components {
        if product == Product::Pwa {
            continue;
        }
        let asset = select_artifact(
            &release.artifacts,
            product,
            std::env::consts::OS,
            std::env::consts::ARCH,
        ).map_err(|error| format!(
            "Cannot select {} for {}/{}: {error}. Check Downloads and license for an available package for this platform. If one is listed, contact support with the installer version.",
            product.name(), std::env::consts::OS, std::env::consts::ARCH
        ))?;
        let existing = state.records.iter().find(|r| r.product == product);
        if existing.is_some_and(|r| !r.complete && r.digest != asset.sha256) {
            return Err("An incomplete installation uses a different package. Resume with the link for the original release if it is still available. If you cannot resume, contact support with the component and installer version before removing any files.".into());
        }
        let action = if existing.is_some_and(|r| r.complete && r.digest == asset.sha256) {
            "Check existing installation"
        } else if existing.is_some_and(|r| r.complete) {
            "Upgrade"
        } else {
            "Install / resume"
        };
        cliclack::log::info(format!(
            "{action}: {} ({} MiB)",
            asset.filename,
            asset.size_bytes / 1_048_576
        ))?;
        selected.push((product, asset));
    }
    let upgrade = selected.iter().any(|(product, asset)| {
        *product == Product::Server
            && state
                .records
                .iter()
                .any(|r| r.product == Product::Server && r.complete && r.digest != asset.sha256)
    });
    let home = dirs::home_dir().ok_or("Cannot locate the home directory for recovery settings")?;
    let recovery_plan = state
        .records
        .iter()
        .find(|r| r.product == Product::Server)
        .filter(|r| {
            args.components.contains(&Product::Server) && r.directory.join(".env").is_file()
        })
        .map(|r| {
            backups::plan(&home, &r.directory, args.backup_key_file.as_deref()).map_err(
                recovery("Reading backup and recovery settings", "Check access to the original bundle and recovery folder. Keep the matching backup key and restore it from a safe copy if needed."),
            )
        })
        .transpose()?;
    if let Some(record) = &recovery_plan {
        args.backup_key_file = Some(record.key_file.clone());
        if upgrade {
            if args.backup_dir.is_none() {
                args.backup_dir = Some(
                    record
                        .backup_root
                        .join(format!("upgrade-{}", uuid::Uuid::new_v4())),
                );
            }
            if args.backup_dir.as_ref().is_some_and(|p| p.exists()) {
                return Err("The upgrade backup directory already exists. Choose a new path with --backup-dir and keep the existing backup intact.".into());
            }
        }
        cliclack::log::info(format!(
            "Backup key ({}): {}\nBackup folder: {}",
            if record.key_file.exists() {
                "reuse"
            } else {
                "generate securely after confirmation"
            },
            record.key_file.display(),
            args.backup_dir
                .as_ref()
                .unwrap_or(&record.backup_root)
                .display()
        ))?;
    }
    if args.components.contains(&Product::Pwa) {
        cliclack::log::info(
            "PWA uses the server's web app; no separate runtime or download is needed",
        )?;
    }
    for check in prerequisites::preview(
        args.components.contains(&Product::Server),
        args.engine.as_deref(),
    ) {
        cliclack::log::info(check)?;
    }
    if args.plan {
        cliclack::outro("Plan complete; no local installation changes made")?;
        return Ok(());
    }
    let confirmation = if !args.components.contains(&Product::Server) {
        "Install client apps only? Server data, billing and license activation are unchanged."
    } else if release.license_expires_at.is_some() {
        "Proceed with setup using your existing licence? Its expiry and limits are preserved. A fresh installation starts with an empty server."
    } else if state
        .records
        .iter()
        .any(|r| r.product == Product::Server && r.complete)
    {
        "Proceed with this update plan? Existing server identity, data and license expiry are preserved. Missing prerequisites will be installed."
    } else if release.subscription {
        "Proceed with this plan? Your paid license will be bound to this server. Missing prerequisites will be installed."
    } else {
        "Proceed with this plan? Fresh server activation starts the trial's 10 days. Missing prerequisites will be installed."
    };
    if !args.yes && (!interactive || !cliclack::confirm(confirmation).interact()?) {
        return Err(
            "Installation cancelled; use --yes with explicit components for automation".into(),
        );
    }
    fs::create_dir_all(&root)
        .map_err(recovery("Creating the installer directory", CHECK_STORAGE))?;
    let _lock = lock_installation(&root)?;
    if fs::read(root.join("installation.json")).ok() != initial_state {
        return Err("Installation state changed while preparing the plan; rerun to inspect the updated installation".into());
    }
    // Reload under the lock so another invocation cannot silently replace newer state.
    // The unchanged on-disk snapshot was checked above. Keep the read-only
    // discovery/adoption decisions prepared before confirmation.
    if let Some(value) = &connection {
        value
            .save(&root)
            .map_err(recovery("Saving the server connection file", CHECK_STORAGE))?;
    }
    state.selected_products = args.components.clone();
    state.save(&root)?;
    if args.directory.is_none() && root != base_root {
        let selected = root
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("Invalid selected setup directory")?;
        let save_pointer = || -> Result<()> {
            let mut pointer = AtomicWriteFile::open(base_root.join("active-setup"))?;
            pointer.write_all(selected.as_bytes())?;
            pointer.commit()?;
            Ok(())
        };
        save_pointer().map_err(recovery("Recording the active setup folder", CHECK_STORAGE))?;
    }
    let has_server = args.components.contains(&Product::Server);
    let node = if has_server {
        Some(prerequisites::node(&root, !args.no_install_prerequisites).map_err(recovery(
            "Preparing Node.js 24",
            "Check HTTPS access to nodejs.org and write access to the installer folder, or install Node.js 24 on PATH and rerun.",
        ))?)
    } else {
        None
    };
    let prior = state.records.iter().find(|r| r.product == Product::Server);
    let recorded_engine = prior.and_then(|r| r.engine.clone());
    let engine = if has_server {
        prerequisites::choose_engine(args.engine.as_deref().or(recorded_engine.as_deref()))
    } else {
        String::new()
    };
    if args.compose_provider.is_none() {
        args.compose_provider = prior.and_then(|r| r.provider.clone());
    }
    if has_server {
        prerequisites::engine(
            &engine,
            &mut args.compose_provider,
            &root,
            !args.no_install_prerequisites,
        ).map_err(recovery("Preparing the server container engine", "Check the package manager output, start the selected Docker or Podman engine, and verify Compose works from this account before retrying."))?;
        if let Some(record) = &recovery_plan {
            let directory = state
                .records
                .iter()
                .find(|r| r.product == Product::Server)
                .ok_or("Missing server")?;
            prepare_recovery(record, node.as_ref().unwrap(), &directory.directory)?;
        }
    }
    let mut server_directory = None;
    for (product, asset) in selected {
        let old = state.records.iter().find(|r| r.product == product);
        if let Some(record) = old.filter(|r| r.complete && r.digest == asset.sha256) {
            if !record.directory.is_dir() {
                return Err("The recorded installation folder is missing. Restore it from backup before retrying. For a lost server, use Replace server in Manage to prepare a fresh setup.".into());
            }
            if product == Product::Desktop && cfg!(target_os = "macos") {
                let package = record.directory.join(&asset.filename);
                if !mac_package_ready(&package, &asset.sha256)? {
                    state
                        .records
                        .iter_mut()
                        .find(|r| r.product == product)
                        .unwrap()
                        .complete = false;
                    state.save(&root)?;
                    continue;
                }
            }
            if product == Product::Server {
                server_directory = Some(record.directory.clone());
                finish_license(
                    &api,
                    &release,
                    node.as_ref().unwrap(),
                    &record.directory,
                    &args,
                    &engine,
                )
                .map_err(|error| format!("Could not resume server license setup: {error}"))?;
            }
            cliclack::log::success(format!("{} is current", product.name()))?;
            continue;
        }
        let old_directory = old.filter(|r| r.complete).map(|r| r.directory.clone());
        if product == Product::Server
            && old_directory.is_some()
            && (args.backup_dir.is_none() || args.backup_key_file.is_none())
        {
            return Err("This server is already installed and the selected package would upgrade it. Rerun with --backup-dir pointing to a new directory and --backup-key-file pointing to your existing 32-byte backup key. To check or start the current installation, choose Local server settings.".into());
        }
        let pending = old
            .filter(|r| !r.complete && r.digest == asset.sha256)
            .map(|r| r.directory.clone());
        let mut directory = if let Some(path) = pending {
            path
        } else {
            let work = root.join(format!("{}-{}", product.name(), uuid::Uuid::new_v4()));
            fs::create_dir(&work)
                .map_err(recovery("Creating a package staging folder", CHECK_STORAGE))?;
            let download = work.join(&asset.filename);
            let spinner = cliclack::spinner();
            spinner.start(format!("Downloading and verifying {}", asset.filename));
            if let Err(error) = api.download(&asset, &download) {
                spinner.stop("Download stopped");
                return Err(
                    format!("Could not download and verify {}: {error}", asset.filename).into(),
                );
            }
            spinner.stop("SHA-256 and size verified");
            let extracted = work.join("app");
            if product != Product::Desktop
                && (asset.filename.ends_with(".zip")
                    || asset.filename.ends_with(".tar.gz")
                    || asset.filename.ends_with(".tar"))
            {
                archive::extract(&download, &extracted, false).map_err(recovery(
                    "Extracting the verified package",
                    "Check free disk space and folder permissions. If the verified archive is still rejected, contact support with its package name.",
                ))?;
                archive::find(
                    &extracted,
                    match product {
                        Product::Server => "install.mjs",
                        Product::Extension => "manifest.json",
                        Product::Cli => {
                            if cfg!(windows) {
                                "127vaults.exe"
                            } else {
                                "127vaults"
                            }
                        }
                        _ => return Err("Unexpected archive format".into()),
                    },
                ).map_err(recovery("Finding the package entry point", "Download the current installer. If the verified package is still missing its entry point, contact support with the package name."))?
            } else {
                work
            }
        };
        if product == Product::Server && args.hostname.is_some() {
            let supported = fs::read_to_string(directory.join("lib/private-network.mjs"))
                .is_ok_and(|source| source.contains("verifyHostnameAddress"));
            if !supported {
                return Err("This catalogue server does not support custom DNS yet. Deployed 0.1.7 can be installed/upgraded without --hostname; use a future DNS-capable server release for this option. Downloaded bytes were not modified".into());
            }
        }
        if matches!(product, Product::Cli | Product::Extension)
            && let Some(previous) = old_directory.as_ref()
        {
            state.pending_upgrade = Some(directory.clone());
            state.save(&root)?;
            replace_staged(&directory, previous, &root)?;
            directory.clone_from(previous);
            state.pending_upgrade = None;
        }
        // Keep the old server receipt until upgrade succeeds; recovery must never
        // reinterpret a half-completed upgrade as a fresh install.
        if old_directory.is_none() || product != Product::Server {
            state.record(Record {
                product,
                digest: asset.sha256.clone(),
                directory: directory.clone(),
                complete: false,
                engine: Some(engine.clone()),
                provider: args.compose_provider.clone(),
            });
            state.save(&root)?;
        }
        match product {
            Product::Server => {
                let node = node.as_ref().unwrap();
                if let Some(old) = old_directory {
                    state.pending_upgrade = Some(directory.clone());
                    state.save(&root)?;
                    let mut command = Command::new(node);
                    command
                        .current_dir(&directory)
                        .args(["install.mjs", "upgrade", "--from"])
                        .arg(old)
                        .arg("--backup-dir")
                        .arg(std::path::absolute(args.backup_dir.as_ref().unwrap())?)
                        .arg("--backup-key-file")
                        .arg(fs::canonicalize(args.backup_key_file.as_ref().unwrap())?);
                    add_options(&mut command, &args, &engine, false);
                    prerequisites::stage("Server upgrade", &mut command).map_err(|error| {
                        format!("{error} Open the recorded server bundle and check its server and database status. Follow the interrupted-upgrade recovery instructions before attempting another upgrade.")
                    })?;
                    state.pending_upgrade = None;
                } else {
                    if !resume_running_server {
                        discovery::check_fresh_port(args.endpoint.as_deref(), args.tailscale)?;
                    }
                    let mut command = Command::new(node);
                    command
                        .current_dir(&directory)
                        .args(["install.mjs", "setup"]);
                    add_options(&mut command, &args, &engine, true);
                    // Each fresh installation gets its own identity outside the bundle.
                    // Never silently reuse the legacy global ~/.127vaults-test keys.
                    if !directory.join(".env").exists() {
                        command.arg("--private-dir").arg(
                            root.join("identities")
                                .join(uuid::Uuid::new_v4().to_string()),
                        );
                    }
                    prerequisites::stage(
                        "Server certificates and container startup",
                        &mut command,
                    ).map_err(|error| {
                        format!("{error} Check that {engine} is running and inspect the server and database container logs. Once the cause is fixed, rerun with the same setup link to resume.")
                    })?;
                }
                // Save successful setup/upgrade before license network access, so a
                // disconnected trial service can be retried without another upgrade.
                state.record(Record {
                    product,
                    digest: asset.sha256.clone(),
                    directory: directory.clone(),
                    complete: true,
                    engine: Some(engine.clone()),
                    provider: args.compose_provider.clone(),
                });
                state.save(&root)?;
                if recovery_plan.is_none() {
                    let record = backups::plan(&home, &directory, args.backup_key_file.as_deref())?;
                    prepare_recovery(&record, node, &directory)?;
                }
                finish_license(&api, &release, node, &directory, &args, &engine)
                    .map_err(|error| format!("Could not finish server license setup: {error}"))?;
                server_directory = Some(directory.clone());
            }
            Product::Desktop => {
                prerequisites::desktop(!args.no_install_prerequisites).map_err(recovery(
                    "Preparing Desktop prerequisites",
                    "Check the package manager output, install the missing Desktop dependencies for your platform, then rerun.",
                ))?;
                let package = directory.join(&asset.filename);
                if transport::file_hash(&package)? != asset.sha256 {
                    return Err(
                        "Desktop package changed since download. Keep your installed apps and contact support with the package name so you can resume with a verified copy.".into(),
                    );
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&package, fs::Permissions::from_mode(0o700)).map_err(
                        recovery(
                            "Making the verified Desktop package executable",
                            CHECK_STORAGE,
                        ),
                    )?;
                }
                if cfg!(windows) {
                    prerequisites::run(Command::new(&package).arg("/S")).map_err(recovery(
                        "Installing Desktop",
                        "Close running Desktop instances, complete any pending Windows restart, and rerun from the same account.",
                    ))?;
                } else if cfg!(target_os = "macos") {
                    if !mac_package_ready(&package, &asset.sha256)? {
                        continue;
                    }
                } else {
                    let launcher = root.join("127vaults-desktop.AppImage");
                    let install_launcher = || -> Result<()> {
                        let mut output = AtomicWriteFile::open(&launcher)?;
                        std::io::copy(&mut fs::File::open(&package)?, &mut output)?;
                        output.commit()?;
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::PermissionsExt;
                            fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700))?;
                        }
                        Ok(())
                    };
                    install_launcher()
                        .map_err(recovery("Installing the Desktop launcher", CHECK_STORAGE))?;
                    cliclack::log::info(format!(
                        "Stable Desktop launcher: {}",
                        launcher.display()
                    ))?;
                }
            }
            Product::Extension => cliclack::note(
                "Browser approval required",
                format!(
                    "Open chrome://extensions or edge://extensions, enable Developer mode, choose Load unpacked, and select {}. Keep this folder in place.",
                    directory.display()
                ),
            )?,
            Product::Cli => cliclack::log::info(format!(
                "CLI installed at {}. Add this folder to PATH. Follow its README to register the native connector.",
                directory.display()
            ))?,
            Product::Pwa => {}
        }
        state.record(Record {
            product,
            digest: asset.sha256,
            directory,
            complete: product != Product::Extension,
            engine: Some(engine.clone()),
            provider: args.compose_provider.clone(),
        });
        state.save(&root)?;
        cliclack::log::success(format!("{} package installed", product.name()))?;
    }
    if let Some(directory) = server_directory {
        cliclack::note(
            "Server bundle folder",
            format!(
                "{}\nKeep this folder for maintenance on the server host. Open Server Admin → Maintenance & updates for launcher commands.",
                directory.display()
            ),
        )?;
        guide_server_owner(
            &state,
            &root,
            node.as_ref().ok_or("Server runtime unavailable")?,
            &directory,
            &args,
            &engine,
            interactive && !args.yes,
        )
        .map_err(recovery("Finishing local server setup", RESUME_LOCAL))?;
    }
    if args.components.contains(&Product::Extension) {
        let index = state
            .records
            .iter()
            .position(|r| r.product == Product::Extension)
            .ok_or("Extension package is missing")?;
        // Older receipts marked extraction as complete; require connector setup too.
        state.records[index].complete = false;
        state.save(&root)?;
        let candidates: Vec<_> = state
            .records
            .iter()
            .filter(|r| matches!(r.product, Product::Cli | Product::Desktop) && r.complete)
            .map(|r| r.directory.clone())
            .collect();
        extension_setup::setup(
            &root,
            &state.records[index].directory,
            &args.extension_ids,
            args.extension_host.as_deref(),
            &candidates,
            interactive,
        )?;
        state.records[index].complete = true;
        state.save(&root)?;
    }
    if args.components.contains(&Product::Pwa) {
        cliclack::note(
            "Install the PWA",
            format!(
                "Open {} in your browser after verifying and trusting the server CA, then choose Install app / Add to Dock. Browser approval completes installation.",
                args.server_url
                    .as_deref()
                    .unwrap_or("the server's reported HTTPS address")
            ),
        )?;
    }
    if connection.is_some() {
        cliclack::log::info(format!(
            "Your public connection file is ready to import: {}",
            root.join("server-connection.127vaults-server").display()
        ))?;
    }
    if let Some(connection) = &connection {
        let browser_setup = || -> Result<()> {
            let (ca, fingerprint) = connection.save_public_ca(&root)?;
            let ca = browser_trust::export_public_ca(
                &ca,
                &browser_trust::export_directory()?,
                &fingerprint,
            )?;
            browser_trust::guide(
                &root,
                &ca,
                &connection.server_url,
                &fingerprint,
                interactive && !args.yes,
            )
        };
        if let Err(error) = browser_setup() {
            cliclack::log::warning(format!(
                "Browser trust needs attention: {error}. Check write access to Downloads or ask your administrator for a verified public CA. Follow setup-guide.html#browser-trust. You can still import the connection file in Desktop."
            ))?;
        }
    }
    if interactive
        && !args.yes
        && args.components.contains(&Product::Desktop)
        && !args.components.contains(&Product::Server)
    {
        offer_desktop(&root, &state, connection.is_some())?;
    }
    finish_setup(&root, &state, &args.components)
}

fn mac_package_ready(package: &Path, digest: &str) -> Result<bool> {
    if let Err(error) = journey::install_mac(package, digest) {
        if transport::file_hash(package)? != digest {
            return Err("Desktop package changed".into());
        }
        cliclack::log::warning(format!(
            "Desktop staged only ({error}). Open {} to install Desktop manually.",
            package.display()
        ))?;
        return Ok(false);
    }
    cliclack::log::info(format!(
        "Desktop app: {}",
        package.with_file_name(journey::MAC_APP).display()
    ))?;
    Ok(true)
}

fn prepare_recovery(record: &backups::Recovery, node: &Path, directory: &Path) -> Result<()> {
    backups::prepare(record, node, directory).map_err(|error| {
        format!("Preparing backup and recovery failed: {error}. Check write access to {} and access to the existing backup key. Restore the matching key from your safe copy if it is missing, then resume setup.", record.backup_root.display()).into()
    })
}

fn checked_server(state: &State) -> Option<journey::NextStep> {
    let r = state
        .records
        .iter()
        .find(|r| r.product == Product::Server && r.complete)?;
    let required = r
        .engine
        .as_deref()
        .filter(|e| matches!(*e, "docker" | "podman"))
        .and_then(|engine| discovery::owner_setup_required(&r.directory, engine).ok());
    Some(journey::server_step(required))
}

fn finish_setup(root: &Path, state: &State, products: &[Product]) -> Result<()> {
    let mut steps = Vec::new();
    for &product in products {
        let installed = state
            .records
            .iter()
            .any(|r| r.product == product && r.complete);
        if product == Product::Server && installed {
            continue;
        }
        let mut step = journey::progress_step(root, product, installed);
        if product == Product::Desktop && (products.contains(&Product::Server) || !installed) {
            step.state = if installed { "installed" } else { "staged" };
            step.action = if installed {
                "Use the public connection file in Desktop."
            } else {
                "Open the verified Desktop package shown above."
            };
        } else {
            cliclack::log::info(format!(
                "{} · {}\n{}",
                step.component, step.state, step.action
            ))?;
        }
        steps.push(step);
    }
    if products.contains(&Product::Server)
        && let Some(step) = checked_server(state)
    {
        cliclack::outro(format!("{}\n{}", step.state, step.action))?;
        steps.push(step);
    }
    journey::save_progress(root, &steps).map_err(recovery(
        "Saving the setup checklist",
        "Check write access to the state folder. To view current setup status, reopen the installer with --review-setup.",
    ))?;
    if !products.contains(&Product::Server) {
        cliclack::outro("Use the steps above to connect your apps.")?;
    }
    Ok(())
}

fn offer_desktop(root: &Path, state: &State, connection: bool) -> Result<()> {
    let Some(record) = state.records.iter().find(|r| r.product == Product::Desktop) else {
        return Ok(());
    };
    if !record.complete {
        return Ok(());
    }
    if let Ok(path) = journey::launcher(root, record) {
        if !cliclack::confirm("Open Desktop now?").interact()? {
            return Ok(());
        }
        if journey::open_desktop(root, &path, connection).is_ok() {
            return Ok(());
        }
    }
    let file = if connection {
        root.join("server-connection.127vaults-server")
    } else {
        record.directory.clone()
    };
    cliclack::log::warning(format!(
        "Desktop could not launch. {} {}",
        if connection {
            "Import this file in Desktop:"
        } else {
            "Open Desktop from:"
        },
        file.display()
    ))?;
    Ok(())
}

fn choose_server_network(args: &mut Args) -> Result<()> {
    let mode = cliclack::select("Who needs to reach this vault?")
        .item(
            "loopback",
            "This computer only",
            "Keep the vault on this computer",
        )
        .item(
            "lan",
            "Devices on my home network",
            "Use this server’s private IPv4 address",
        )
        .item(
            "tailscale",
            "Devices on my Tailscale network",
            "Use Tailscale already installed and signed in on this server",
        )
        .interact()?;
    args.tailscale = mode == "tailscale";
    if mode == "lan" {
        args.endpoint = Some(crate::journey::prompt_text(
            "Private IPv4 address of this server",
            "",
            |value| {
                value
                    .parse::<std::net::Ipv4Addr>()
                    .ok()
                    .filter(std::net::Ipv4Addr::is_private)
                    .map(|_| ())
                    .ok_or(
                        "Enter this computer’s private LAN IPv4 address, for example 192.168.1.20.",
                    )
            },
        )?);
    }
    Ok(())
}

fn running_staged_server(state: &State, servers: &[discovery::Server]) -> bool {
    let [server] = servers else {
        return false;
    };
    state.records.iter().any(|record| {
        record.product == Product::Server
            && !record.complete
            && record.engine.as_deref() == Some(server.engine.as_str())
            && record.directory.join(".env").is_file()
            && record.directory.canonicalize().ok().as_ref() == Some(&server.directory)
    })
}

fn reconcile_server(args: &mut Args, state: &mut State) -> Result<()> {
    let servers = discover_servers(args.engine.as_deref())?;
    reconcile_discovered(args, state, servers)
}

fn discover_servers(engine: Option<&str>) -> Result<Vec<discovery::Server>> {
    Ok(discovery::discover(engine).map_err(recovery(
        "Inspecting published local servers",
        "Check the original Docker or Podman connection and run server list again. If the intended server has no publication, locate its original bundle before selecting an installation.",
    ))?)
}

fn reconcile_discovered(
    args: &mut Args,
    state: &mut State,
    servers: Vec<discovery::Server>,
) -> Result<()> {
    if servers.len() > 1 {
        let paths = servers
            .iter()
            .map(|s| format!("{} ({})", s.directory.display(), s.engine))
            .collect::<Vec<_>>()
            .join("\n");
        return Err(format!("Multiple published servers found. Select the intended initialized bundle with --from and --engine; preserve all installations:\n{paths}").into());
    }
    let old = state.records.iter().find(|r| r.product == Product::Server);
    if let Some(server) = servers.into_iter().next() {
        let matches = old.is_some_and(|r| {
            fs::canonicalize(&r.directory).ok().as_ref() == Some(&server.directory)
        });
        if !matches {
            if old.is_some_and(|r| r.complete) {
                return Err("The recorded server differs from the running server. Inspect both installations and explicitly select the intended state directory; neither was modified".into());
            }
            if let Some(record) = old {
                cliclack::log::warning(format!(
                    "An incomplete separate setup is preserved at {}. The published server will be updated instead",
                    record.directory.display()
                ))?;
            }
            if let Some(index) = state
                .records
                .iter()
                .position(|r| r.product == Product::Server)
            {
                let preserved = state.records.remove(index);
                state.preserved_server_setups.push(preserved);
            }
            cliclack::log::info(format!(
                "Found existing server: {}. Preserve its identity, database, CA, license and admin account",
                server.directory.display()
            ))?;
            args.engine = Some(server.engine.clone());
            state.record(Record {
                product: Product::Server,
                digest: String::new(),
                directory: server.directory,
                complete: true,
                engine: Some(server.engine),
                provider: args.compose_provider.clone(),
            });
        }
    } else if old.is_none_or(|r| !r.complete) {
        discovery::check_fresh_port(args.endpoint.as_deref(), args.tailscale)?;
    }
    Ok(())
}

fn verify_invitation_binding(
    state: &State,
    binding: Option<&str>,
    identify: impl Fn(&Path, &str) -> Result<String>,
) -> Result<()> {
    let Some(expected) = binding else {
        return Ok(());
    };
    let record = state.records.iter().find(|r| r.product == Product::Server)
        .ok_or("This setup link is already bound to an installation. Start/adopt that server with --from; replace a lost server in Manage before fresh installation")?;
    let actual = identify(
        &record.directory,
        record.engine.as_deref().unwrap_or_default(),
    )?;
    if actual != expected {
        return Err("Setup link is bound to another installation. No upgrade or new identity was started; select the matching server or replace a lost server in Manage".into());
    }
    Ok(())
}

fn license_request(release: &Release, identity: &str) -> Result<serde_json::Value> {
    uuid::Uuid::parse_str(identity)?;
    if release
        .installation_id
        .as_deref()
        .is_some_and(|previous| previous != identity)
    {
        return Err("This setup link belongs to another server. Replace the lost server in Manage, then use ordinary setup".into());
    }
    Ok(serde_json::json!({"installationId":identity}))
}

fn add_options(command: &mut Command, args: &Args, engine: &str, fresh: bool) {
    if engine == "docker" {
        command.arg("--docker");
    }
    if let Some(provider) = &args.compose_provider {
        command.arg("--compose-provider").arg(provider);
    }
    if fresh {
        if let Some(endpoint) = &args.endpoint {
            command.arg("--endpoint").arg(endpoint);
        }
        if args.tailscale {
            command.arg("--tailscale");
        }
        if let Some(hostname) = &args.hostname {
            command.arg("--hostname").arg(hostname);
        }
    }
}

fn finish_license(
    api: &transport::Api,
    release: &Release,
    node: &Path,
    directory: &Path,
    args: &Args,
    engine: &str,
) -> Result<()> {
    if args.keep_existing_license {
        let actual = discovery::existing_license(directory, engine)?;
        if args.expected_license.as_ref() != Some(&actual) {
            return Err("Existing installation/license changed during the update. Preserve backups and inspect the running server; no trial license was installed".into());
        }
        // A completed license transfer may have stopped before renewal setup. Only
        // use this entitlement's refresh credential when it matches this server.
        if should_resume_subscription(release, actual["installationId"].as_str()) {
            configure_subscription(node, directory, download_subscription_settings(api, true)?)?;
            let mut start = Command::new(node);
            start
                .current_dir(directory)
                .args(["server.mjs", "install", "start"]);
            add_options(&mut start, args, engine, false);
            existing_identity_options(&mut start, directory)?;
            prerequisites::stage("Server startup", &mut start).map_err(|error| {
                format!("Could not start the server after renewal setup: {error}")
            })?;
        }
        cliclack::log::success(
            "Existing license, installation binding and expiry preserved; no trial activation or license download",
        )?;
        return Ok(());
    }
    let mut identify = Command::new(node);
    identify
        .current_dir(directory)
        .args(["server.mjs", "install", "identify"]);
    add_options(&mut identify, args, engine, false);
    existing_identity_options(&mut identify, directory)?;
    let output = identify.bounded_output().map_err(|error| {
        format!(
            "Could not run the server identity check with {} in {}: {error}. {CHECK_ENGINE}",
            node.display(),
            directory.display()
        )
    })?;
    if !output.status.success() {
        return Err("Cannot read the running installation identity; restore server health before binding a license".into());
    }
    let text = String::from_utf8(output.stdout).map_err(recovery(
        "Reading the server identity response",
        CHECK_ENGINE,
    ))?;
    let id = text
        .lines()
        .find_map(|line| line.strip_prefix("Installation ID: "))
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .ok_or("The running server returned a missing or invalid installation ID. Check the original bundle and server status before retrying license setup.")?;
    api.request("activate", Some(&license_request(release, id)?))?;
    let license = api.entitlement_file("license", "signed server license", 65536)?;
    // Complete entitlement downloads before changing the local license.
    let subscription = download_subscription_settings(api, release.subscription)?;
    let path = directory.join(format!("trial-license-{}.json", uuid::Uuid::new_v4()));
    fs::write(&path, license)
        .map_err(recovery("Staging the signed server license", CHECK_STORAGE))?;
    let result = (|| -> Result<()> {
        let mut install = Command::new(node);
        install
            .current_dir(directory)
            .args(["server.mjs", "install", "license", "--file"])
            .arg(&path);
        add_options(&mut install, args, engine, false);
        existing_identity_options(&mut install, directory)?;
        prerequisites::stage("Signed licence installation", &mut install)
            .map_err(|error| format!("Could not install the signed server license: {error}"))?;
        configure_subscription(node, directory, subscription)?;
        let mut start = Command::new(node);
        start
            .current_dir(directory)
            .args(["server.mjs", "install", "start"]);
        add_options(&mut start, args, engine, false);
        existing_identity_options(&mut start, directory)?;
        prerequisites::stage("Server startup", &mut start)
            .map_err(recovery("Starting the licensed server", CHECK_ENGINE))?;
        Ok(())
    })();
    let _ = fs::remove_file(path);
    result
}

fn should_resume_subscription(release: &Release, identity: Option<&str>) -> bool {
    release.subscription && identity.is_some() && release.installation_id.as_deref() == identity
}

fn configure_subscription(
    node: &Path,
    directory: &Path,
    subscription: Option<Vec<u8>>,
) -> Result<()> {
    if let Some(settings) = subscription {
        let subscription_path =
            directory.join(format!("subscription-{}.json", uuid::Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&subscription_path)
            .map_err(recovery("Staging subscription settings", CHECK_STORAGE))?;
        let written = file.write_all(&settings);
        drop(file);
        let mut configure = Command::new(node);
        configure
            .current_dir(directory)
            .args([
                "--input-type=module",
                "--eval",
                include_str!("../subscription-setup.mjs"),
                "--",
                "--installer-subscription",
            ])
            .arg(directory)
            .arg(&subscription_path);
        let result = (|| -> Result<()> {
            written.map_err(recovery("Writing subscription settings", CHECK_STORAGE))?;
            prerequisites::stage("Subscription renewal setup", &mut configure).map_err(|error| {
                format!("Could not configure automatic subscription renewal: {error}. Check write access to the original server bundle and rerun with the same setup link. If it persists, contact support with the installer version.").into()
            })
        })();
        let _ = fs::remove_file(subscription_path);
        result?;
    }

    Ok(())
}

fn download_subscription_settings(api: &transport::Api, needed: bool) -> Result<Option<Vec<u8>>> {
    if !needed {
        return Ok(None);
    }
    api.entitlement_file("subscription", "subscription settings", 4096)
        .map(Some)
}

fn existing_identity_options(command: &mut Command, directory: &Path) -> Result<()> {
    let config_path = directory.join(".env");
    let config = fs::read_to_string(&config_path).map_err(|error| {
        format!(
            "Could not read server configuration {}: {error}",
            config_path.display()
        )
    })?;
    let private = config
        .lines()
        .find_map(|line| line.strip_prefix("VAULTS_TLS_DIR="))
        .ok_or("Missing existing private identity directory")?;
    command.arg("--private-dir").arg(private);
    if config
        .lines()
        .any(|line| line == "VAULTS_ACCESS_MODE=tailscale")
    {
        command.arg("--tailscale");
    }
    Ok(())
}

fn setup_root(base: &Path, setup_id: &str, fresh: bool, use_active: bool) -> PathBuf {
    let separate = base.join("setups").join(setup_id);
    if separate.join("installation.json").is_file()
        || fresh && base.join("installation.json").is_file()
    {
        separate
    } else if !fresh && use_active {
        active_installer_root(base.to_path_buf())
    } else {
        base.to_path_buf()
    }
}

fn active_installer_root(base: PathBuf) -> PathBuf {
    // Only a fixed-length setup ID can select a child; no arbitrary paths/symlinks in the pointer.
    let id = fs::read_to_string(base.join("active-setup")).unwrap_or_default();
    if id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        let selected = base.join("setups").join(id);
        if selected.join("installation.json").is_file() {
            return selected;
        }
    }
    base
}

fn local_installer_root(args: &Args) -> Result<PathBuf> {
    args.directory
        .clone()
        .or_else(|| dirs::data_local_dir().map(|path| active_installer_root(path.join("127Vaults/installer"))))
        .ok_or_else(|| "Cannot find the local data folder. Use --directory with the original installer state folder.".into())
}

fn resume_mac_desktop(root: &Path, state: &mut State) -> Result<()> {
    // 0.1.29 recorded the downloaded ZIP as complete without installing the app.
    if let Some(desktop) = state
        .records
        .iter_mut()
        .find(|r| r.product == Product::Desktop)
    {
        let archive = fs::read_dir(&desktop.directory)
            .into_iter()
            .flatten()
            .filter_map(std::result::Result::ok)
            .map(|entry| entry.path())
            .find(|path| {
                path.extension().is_some_and(|e| e == "zip")
                    && path.is_file()
                    && transport::file_hash(path).is_ok_and(|hash| hash == desktop.digest)
            });
        if let Some(package) = archive {
            desktop.complete = mac_package_ready(&package, &desktop.digest)?;
            state.save(root)?;
        } else {
            desktop.complete = false;
            cliclack::log::warning(
                "Cannot verify the recorded Desktop package. Use the public connection file below in your trusted Desktop app.",
            )?;
        }
    }
    Ok(())
}

fn manage_local_server(
    args: &mut Args,
    action: LocalServerAction,
    interactive: bool,
) -> Result<()> {
    if args.plan {
        return cli::preview_server(args, action);
    }
    if matches!(action, LocalServerAction::Setup) && !interactive {
        return Err("Local setup requires an interactive terminal".into());
    }
    let root = local_installer_root(args)?;
    let _lock = lock_installation(&root)?;
    let mut state = State::load(&root)?;
    if state.pending_upgrade.is_some() {
        return Err("An interrupted upgrade needs recovery before local server maintenance".into());
    }
    let record = state
        .records
        .iter()
        .find(|record| record.product == Product::Server && record.complete)
        .ok_or("No completed server installation was recorded here. Use --directory with the original installer state folder, or resume an incomplete setup with its original setup link.")?;
    namespace::Namespace::current()?.validate_profile(&record.directory)?;
    let engine = record
        .engine
        .as_deref()
        .filter(|name| matches!(*name, "docker" | "podman"))
        .ok_or("The recorded server has no supported container engine")?;
    if args
        .engine
        .as_deref()
        .is_some_and(|requested| requested != engine)
    {
        return Err("Server management uses the recorded container engine; omit --engine or use the recorded engine".into());
    }
    args.compose_provider.clone_from(&record.provider);
    prerequisites::engine(engine, &mut args.compose_provider, &root, false)?;
    let node = prerequisites::node(&root, false)?;
    let migration_mode = match action {
        LocalServerAction::Tailscale => Some("tailscale"),
        LocalServerAction::HomeNetwork => Some("private-lan"),
        LocalServerAction::ThisComputer => Some("loopback"),
        _ => None,
    };
    if let Some(mode) = migration_mode {
        let endpoint = match (action, args.endpoint.as_deref()) {
            (LocalServerAction::HomeNetwork, Some(value)) => value,
            (LocalServerAction::HomeNetwork, None) => {
                return Err(
                    "Home network requires --address with this computer's private IPv4 address"
                        .into(),
                );
            }
            (_, Some(_)) => return Err("--address is only used for LAN network changes".into()),
            _ => "",
        };
        let mut command = Command::new(node);
        command.current_dir(&record.directory).args([
            "--input-type=module",
            "-e",
            include_str!("tailscale-migration.mjs"),
            "--",
            engine,
            mode,
            endpoint,
        ]);
        if let Some(provider) = &record.provider {
            command.arg(provider);
        }
        prerequisites::run(&mut command).map_err(recovery(
            "Changing server network access",
            "Check the launcher output and server status. For LAN, confirm this host owns the selected private address. For Tailscale, verify this host is signed in before retrying.",
        ))?;
        return Ok(());
    }
    if matches!(action, LocalServerAction::Setup) {
        let directory = record.directory.clone();
        let engine = engine.to_owned();
        if cfg!(target_os = "macos") {
            resume_mac_desktop(&root, &mut state)?;
        }
        guide_server_owner(&state, &root, &node, &directory, args, &engine, true)
            .map_err(recovery("Finishing local server setup", RESUME_LOCAL))?;
        return finish_setup(
            &root,
            &state,
            &state.records.iter().map(|r| r.product).collect::<Vec<_>>(),
        );
    }
    let mut command = Command::new(node);
    command.current_dir(&record.directory).args([
        "server.mjs",
        "install",
        if matches!(action, LocalServerAction::Start) {
            "start"
        } else {
            "status"
        },
    ]);
    add_options(&mut command, args, engine, false);
    existing_identity_options(&mut command, &record.directory)?;
    prerequisites::run(&mut command)
        .map_err(recovery("Running local server maintenance", CHECK_ENGINE))?;
    Ok(())
}

fn guide_server_owner(
    state: &State,
    root: &Path,
    node: &Path,
    directory: &Path,
    args: &Args,
    engine: &str,
    interactive: bool,
) -> Result<()> {
    if fs::metadata(directory.join(".env"))?.len() > 65536 {
        return Err("Server configuration too large".into());
    }
    let config = fs::read_to_string(directory.join(".env"))?;
    let field = |prefix| config.lines().find_map(|line| line.strip_prefix(prefix));
    let endpoint = field("VAULTS_ENDPOINT_HOST=").ok_or("Missing server address")?;
    let port = field("VAULTS_PUBLISH_PORT=")
        .unwrap_or("12780")
        .parse::<u16>()?;
    let origin = url::Url::parse(&format!("https://{endpoint}:{port}/"))?;
    if origin.host_str() != Some(endpoint)
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.port_or_known_default() != Some(port)
    {
        return Err("Invalid configured server address".into());
    }
    let private_dir = field("VAULTS_TLS_DIR=").ok_or("Missing private identity directory")?;
    let ca = directory.join(private_dir).join("ca").join("ca.crt");
    let fingerprint = transport::file_hash(&ca)?;
    let ca =
        browser_trust::export_public_ca(&ca, &browser_trust::export_directory()?, &fingerprint)?;
    let identity = discovery::installation_identity(directory, engine).map_err(|e| {
        format!("Server installed. Could not verify local server identity or owner status: {e}")
    })?;
    let connection =
        journey::Connection::host(&origin, identity.clone(), &ca, &fingerprint)?.save(root)?;
    cliclack::note(
        "Server installed",
        "Manage handles your licence and downloads. Server Admin manages this computer’s server. Your first vault owner signs in to the vault with separate credentials.",
    )?;
    let admin_origin = if field("VAULTS_ACCESS_MODE=") == Some("loopback") {
        Some(origin.join("admin/")?)
    } else if field("VAULTS_LOCAL_ADMIN=") == Some("1") {
        Some(url::Url::parse("https://127.0.0.1:12781/admin/")?)
    } else {
        None
    };
    if admin_origin.is_some() {
        let operator_file = directory
            .join(private_dir)
            .join("runtime")
            .join("admin-operators.json");
        guide_local_admin(node, directory, args, engine, interactive, &operator_file)?;
    }
    let admin = admin_origin.as_ref().map_or("disabled", url::Url::as_str);
    cliclack::note(
        "Server addresses",
        format!(
            "Server Admin URL (this computer): {admin}\nVault URL: {origin}\nInstallation ID: {identity}\nDesktop connection file: {}",
            connection.display()
        ),
    )?;
    if let Err(error) = browser_trust::guide(root, &ca, origin.as_str(), &fingerprint, interactive)
    {
        cliclack::log::warning(format!(
            "Browser trust needs attention: {error}. Follow setup-guide.html#browser-trust; the server identity is preserved."
        ))?;
    }
    if !guide_owner_enrollment(node, directory, args, engine, interactive, root, state)? {
        return Ok(());
    }
    let mut start = Command::new(node);
    start
        .current_dir(directory)
        .args(["server.mjs", "install", "start"]);
    add_options(&mut start, args, engine, false);
    existing_identity_options(&mut start, directory)?;
    enrollment_email::guide(
        &directory.join(".env"),
        &directory
            .join(private_dir)
            .join("runtime")
            .join("smtp-password"),
        interactive,
        || prerequisites::stage("Server startup", &mut start),
    )?;
    Ok(())
}

fn guide_owner_enrollment(
    node: &Path,
    directory: &Path,
    args: &Args,
    engine: &str,
    interactive: bool,
    root: &Path,
    state: &State,
) -> Result<bool> {
    let check = || {
        discovery::owner_setup_required(directory, engine).map_err(|error| {
            format!("Could not verify first vault owner status: {error}. Check the local server and run 127vaults-install --local-server setup.")
        })
    };
    if !check()? {
        if interactive {
            offer_desktop(root, state, true)?;
        }
        return Ok(true);
    }
    let mut bootstrap = Command::new(node);
    bootstrap
        .current_dir(directory)
        .args(["server.mjs", "install", "bootstrap"]);
    add_options(&mut bootstrap, args, engine, false);
    existing_identity_options(&mut bootstrap, directory)?;
    if interactive
        && cliclack::confirm("First vault owner still needed. Generate a one-time code now?")
            .initial_value(true)
            .interact()?
    {
        if let Ok(output) = bootstrap.bounded_output()
            && output.status.success()
            && let Ok(text) = String::from_utf8(output.stdout)
        {
            if text
                .lines()
                .any(|line| line == "Owner already exists; bootstrap is closed.")
            {
                cliclack::log::info(
                    "An owner is already enrolled. Sign in with your existing vault account.",
                )?;
                return Ok(true);
            }
            if let Some(code) = owner_setup_code(&text) {
                cliclack::note(
                    "First vault owner still needed",
                    "Confirm the server identity in Desktop and choose Create first owner account. Save your account secret and choose a master password. Keep the one-time code private. It expires in 60 minutes.",
                )?;
                println!("{code}");
                if cliclack::confirm("Copy only the owner code to the clipboard?")
                    .initial_value(false)
                    .interact()?
                    && copy_code(code).is_err()
                {
                    cliclack::log::warning("Clipboard unavailable. Select the code above.")?;
                }
                offer_desktop(root, state, true)?;
                loop {
                    if !cliclack::confirm(
                        "Return here after creating the owner. Check server status now?",
                    )
                    .initial_value(true)
                    .interact()?
                    {
                        return Ok(false);
                    }
                    if !check()? {
                        return Ok(true);
                    }
                    cliclack::log::info(
                        "First vault owner still needed. Complete registration in Desktop, then check again or choose No to exit.",
                    )?;
                }
            }
        }
        let info = discovery::server_status(directory, engine)?;
        let mode = info["license"]["mode"].as_str().unwrap_or("unavailable");
        let reason = info["license"]["validation"]["lastError"]
            .as_str()
            .unwrap_or("none reported");
        cliclack::log::warning(format!(
            "Owner setup is blocked. License: {mode}; online validation: {reason}. Check outbound HTTPS/DNS, then rerun server setup to retry validation with the same identity. No new Manage link or reinstall is needed"
        ))?;
    }

    Ok(false)
}

fn copy_code(code: &str) -> Result<()> {
    use std::process::Stdio;
    let mut cmd = if cfg!(target_os = "macos") {
        Command::new("/usr/bin/pbcopy")
    } else if cfg!(windows) {
        Command::new("clip.exe")
    } else if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        Command::new("wl-copy")
    } else {
        let mut c = Command::new("xclip");
        c.args(["-selection", "clipboard"]);
        c
    };
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    child
        .stdin
        .take()
        .ok_or("Clipboard unavailable")?
        .write_all(code.as_bytes())?;
    if !child.wait()?.success() {
        return Err("Clipboard unavailable".into());
    }
    Ok(())
}

fn guide_local_admin(
    node: &Path,
    directory: &Path,
    args: &Args,
    engine: &str,
    interactive: bool,
    operator_file: &Path,
) -> Result<()> {
    if operator_file.try_exists()?
        || !interactive
        || !cliclack::confirm("Create a local Server Admin operator on this computer?")
            .initial_value(true)
            .interact()?
    {
        return Ok(());
    }
    let username: String =
        crate::journey::prompt_text("Local operator username", "localowner", |value| {
            if (3..=40).contains(&value.len())
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            {
                Ok(())
            } else {
                Err("Use 3–40 letters, digits, hyphens or underscores.")
            }
        })?;
    let password = crate::journey::prompt_password(
        "Choose a separate local operator password (16–256 characters)",
        |value| {
            if (16..=256).contains(&value.encode_utf16().count()) {
                Ok(())
            } else {
                Err("Use 16–256 characters.")
            }
        },
    )?;
    let confirmed_password =
        crate::journey::prompt_password("Confirm the local operator password", move |value| {
            if value == password {
                Ok(())
            } else {
                Err("The passwords do not match.")
            }
        })?;
    prerequisites::stage(
        "Server Admin operator setup",
        Command::new(node)
            .current_dir(directory)
            .args(["server.mjs", "admin", "init", &username])
            .arg(operator_file)
            .env("VAULTS_ADMIN_SETUP_PASSWORD", confirmed_password),
    )?;
    for action in ["stop", "start"] {
        let mut server = Command::new(node);
        server
            .current_dir(directory)
            .args(["server.mjs", "install", action]);
        add_options(&mut server, args, engine, false);
        existing_identity_options(&mut server, directory)?;
        prerequisites::stage(&format!("Server {action} for Admin access"), &mut server)?;
    }
    Ok(())
}

fn owner_setup_code(output: &str) -> Option<&str> {
    let code = output.lines().find_map(|line| {
        line.strip_prefix("One-time owner setup code (expires in 60 minutes): ")
    })?;
    let secret = code.strip_prefix("127V-B1-")?;
    (secret.len() == 43
        && secret
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')))
    .then_some(code)
}

fn replace_staged(staged: &Path, previous: &Path, root: &Path) -> Result<()> {
    let root = fs::canonicalize(root)?;
    let staged = fs::canonicalize(staged)?;
    let previous = fs::canonicalize(previous)?;
    if !staged.starts_with(&root)
        || !previous.starts_with(&root)
        || previous == root
        || staged == previous
    {
        return Err("Client update paths must remain inside the installer directory".into());
    }
    // Browser registration is user-approved local state, absent from release archives.
    let native_manifest = previous.join("com.127vaults.connector.json");
    if native_manifest.is_file() {
        let mut target = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(staged.join("com.127vaults.connector.json"))?;
        std::io::copy(&mut fs::File::open(native_manifest)?, &mut target)?;
    }
    let backup = previous.with_file_name(format!("previous-{}", uuid::Uuid::new_v4()));
    fs::rename(&previous, &backup)?;
    if let Err(error) = fs::rename(&staged, &previous) {
        fs::rename(&backup, &previous)?;
        return Err(error.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn occupied_port_can_resume_only_its_own_staged_server() {
        let folder = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join(".env"), "").unwrap();
        let mut state = super::State::default();
        state.record(super::Record {
            product: super::Product::Server,
            digest: String::new(),
            directory: folder.clone(),
            complete: false,
            engine: Some("docker".into()),
            provider: None,
        });
        let mut servers = [super::discovery::Server {
            directory: folder.canonicalize().unwrap(),
            engine: "docker".into(),
            project: "fixture".into(),
        }];
        assert!(super::running_staged_server(&state, &servers));
        servers[0].engine = "podman".into();
        assert!(!super::running_staged_server(&state, &servers));
        servers[0].engine = "docker".into();
        servers[0].directory = folder.join("different-server");
        assert!(!super::running_staged_server(&state, &servers));
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn package_preflight_rejects_ignored_options_and_invalid_pwa_address() {
        use clap::Parser;
        for (command, expected) in [
            (
                vec!["--components", "desktop", "--backup-dir", "backup"],
                "require the Server component",
            ),
            (
                vec!["--components", "desktop", "--extension-host", "connector"],
                "require the Extension component",
            ),
            (
                vec!["--components", "pwa", "--server-url", "plain text"],
                "Invalid PWA URL",
            ),
        ] {
            let args =
                super::Args::try_parse_from(std::iter::once("installer").chain(command)).unwrap();
            assert!(
                super::validate_package_options(&args)
                    .unwrap_err()
                    .to_string()
                    .contains(expected)
            );
        }
    }

    #[test]
    fn local_state_and_lock_errors_offer_distinct_recovery() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let lock = super::lock_installation(&root).unwrap();
        let busy = super::lock_installation(&root).err().unwrap().to_string();
        assert!(busy.contains("Wait for the other installer to finish"));
        drop(lock);
        let missing = super::lock_installation(&root.join("missing"))
            .err()
            .unwrap()
            .to_string();
        assert!(missing.contains("Check the state folder path and write permissions"));
        assert!(!missing.contains("Installer lock exists"));
        std::fs::write(root.join("installation.json"), b"{").unwrap();
        let corrupt = super::State::load(&root).err().unwrap().to_string();
        assert!(corrupt.contains("restore its matching installation.json from backup"));
        std::fs::remove_dir_all(root).unwrap();
    }

    use super::*;
    #[test]
    fn fresh_grants_preserve_stopped_old_state_and_resume_separate_setups() {
        let base = std::env::temp_dir().join(format!("127v-fresh-state-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join("installation.json"), b"preserved old state").unwrap();
        let first_id = "a".repeat(64);
        let first = setup_root(&base, &first_id, true, true);
        assert_ne!(first, base);
        assert_eq!(
            fs::read(base.join("installation.json")).unwrap(),
            b"preserved old state"
        );
        fs::create_dir_all(&first).unwrap();
        fs::write(first.join("installation.json"), b"new setup").unwrap();
        assert_eq!(setup_root(&base, &first_id, false, true), first);
        fs::write(base.join("active-setup"), &first_id).unwrap();
        assert_eq!(setup_root(&base, &"b".repeat(64), false, true), first);
        assert_ne!(setup_root(&base, &"b".repeat(64), true, true), first);
        fs::write(base.join("active-setup"), "../../outside").unwrap();
        assert_eq!(active_installer_root(base.clone()), base);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn replacement_preparation_conflicts_with_retaining_or_adopting_an_installation() {
        assert!(
            Args::try_parse_from(["installer", "--prepare-replacement"])
                .unwrap()
                .prepare_replacement
        );
        for option in ["--keep-existing-license", "--plan", "--discover"] {
            assert!(Args::try_parse_from(["installer", "--prepare-replacement", option]).is_err());
        }
        assert!(
            Args::try_parse_from(["installer", "--prepare-replacement", "--from", "existing"])
                .is_err()
        );
    }

    #[test]
    fn ordinary_activation_accepts_a_new_binding_but_never_replaces_another_server() {
        let previous = uuid::Uuid::new_v4().to_string();
        let id = uuid::Uuid::new_v4().to_string();
        let mut release = Release {
            protocol_version: 1,
            artifacts: vec![],
            source_revision: "a".repeat(40),
            installation_id: Some(previous.clone()),
            subscription: false,
            license_expires_at: None,
            retired_installation_ids: vec![],
        };
        assert!(license_request(&release, &id).is_err());
        assert_eq!(
            license_request(&release, &previous).unwrap(),
            serde_json::json!({"installationId":previous})
        );
        release.installation_id = None;
        assert_eq!(
            license_request(&release, &id).unwrap(),
            serde_json::json!({"installationId":id})
        );
        assert!(license_request(&release, "invalid").is_err());
        let args = Args::try_parse_from(["installer", "--replace-lost-server"]).unwrap();
        assert!(
            execute(args)
                .unwrap_err()
                .to_string()
                .contains("managed in Manage")
        );
    }

    #[test]
    fn renewal_resume_never_uses_another_installations_credential() {
        let id = uuid::Uuid::new_v4().to_string();
        let mut release = Release {
            protocol_version: 1,
            artifacts: vec![],
            source_revision: "a".repeat(40),
            installation_id: Some(id.clone()),
            subscription: true,
            license_expires_at: None,
            retired_installation_ids: vec![],
        };
        assert!(should_resume_subscription(&release, Some(&id)));
        assert!(!should_resume_subscription(
            &release,
            Some(&uuid::Uuid::new_v4().to_string())
        ));
        assert!(!should_resume_subscription(&release, None));
        release.subscription = false;
        assert!(!should_resume_subscription(&release, Some(&id)));
        release.subscription = true;
        release.installation_id = None;
        assert!(!should_resume_subscription(&release, Some(&id)));
        assert!(!should_resume_subscription(&release, None));
    }

    #[test]
    fn setup_link_option_preserves_the_invitation_alias() {
        for option in ["--setup-link", "--invitation"] {
            let args = Args::try_parse_from(["installer", option, "private-setup-link"]).unwrap();
            assert_eq!(args.invitation.as_deref(), Some("private-setup-link"));
        }
    }
    #[test]
    fn owner_setup_output_accepts_only_the_expected_capability() {
        let code = format!("127V-B1-{}", "a".repeat(43));
        let output = format!("One-time owner setup code (expires in 60 minutes): {code}\r\n");
        assert_eq!(owner_setup_code(&output), Some(code.as_str()));
        assert_eq!(
            owner_setup_code("Owner already exists; bootstrap is closed."),
            None
        );
        assert_eq!(
            owner_setup_code(&format!("{output}more").replace(&code, "127V-B1-invalid")),
            None
        );
    }
    #[test]
    fn network_selection_keeps_same_mode_resumable_and_rejects_silent_migration() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        fs::write(
            root.join(".env"),
            "VAULTS_ACCESS_MODE=loopback\nVAULTS_ENDPOINT_HOST=127.0.0.1\n",
        )
        .unwrap();
        let mut state = State::load(&root).unwrap();
        state.record(Record {
            product: Product::Server,
            digest: "old".into(),
            directory: root.clone(),
            complete: true,
            engine: Some("podman".into()),
            provider: None,
        });
        let args =
            Args::try_parse_from(["installer", "--components", "server", "--tailscale"]).unwrap();
        assert!(validate_network_selection(&args, &state).is_err());
        fs::write(
            root.join(".env"),
            "VAULTS_ACCESS_MODE=tailscale\nVAULTS_ENDPOINT_HOST=100.64.0.10\n",
        )
        .unwrap();
        assert!(validate_network_selection(&args, &state).is_ok());
        let args = Args::try_parse_from([
            "installer",
            "--components",
            "server",
            "--endpoint",
            "10.0.0.11",
        ])
        .unwrap();
        assert!(validate_network_selection(&args, &state).is_err());
        fs::remove_file(root.join(".env")).unwrap();
        state.records[0].complete = false;
        assert!(validate_network_selection(&args, &state).is_ok());
        let args =
            Args::try_parse_from(["installer", "--components", "cli", "--tailscale"]).unwrap();
        assert!(validate_network_selection(&args, &State::default()).is_err());
        assert!(
            Args::try_parse_from(["installer", "--endpoint", "10.0.0.1", "--tailscale"]).is_err()
        );
        for endpoint in ["8.8.8.8", "0.0.0.0", "127.0.0.2", "example.com"] {
            let args = Args::try_parse_from([
                "installer",
                "--components",
                "server",
                "--endpoint",
                endpoint,
            ])
            .unwrap();
            assert!(validate_network_selection(&args, &State::default()).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn discovers_running_server_instead_of_resuming_unrelated_fresh_setup() {
        let mut args = Args::try_parse_from(["installer", "--components", "server"]).unwrap();
        let mut state = State::default();
        state.record(Record {
            product: Product::Server,
            digest: "failed".into(),
            directory: PathBuf::from("failed-separate-setup"),
            complete: false,
            engine: Some("podman".into()),
            provider: None,
        });
        let server = || discovery::Server {
            directory: PathBuf::from("running-server"),
            engine: "podman".into(),
            project: "vaults-test-123456abcdef".into(),
        };
        reconcile_discovered(&mut args, &mut state, vec![server()]).unwrap();
        assert_eq!(state.records[0].directory, PathBuf::from("running-server"));
        assert!(state.records[0].complete);
        assert!(state.records[0].digest.is_empty());
        assert_eq!(
            state.preserved_server_setups[0].directory,
            PathBuf::from("failed-separate-setup")
        );
        assert_eq!(args.engine.as_deref(), Some("podman"));
        assert!(reconcile_discovered(&mut args, &mut state, vec![server(), server()]).is_err());
        state.records[0].directory = PathBuf::from("another-complete-server");
        assert!(reconcile_discovered(&mut args, &mut state, vec![server()]).is_err());
        assert_eq!(
            state.records[0].directory,
            PathBuf::from("another-complete-server")
        );
    }

    #[test]
    fn bound_trial_refuses_another_identity_before_upgrade() {
        let id = uuid::Uuid::new_v4().to_string();
        let root = PathBuf::from("existing-bundle");
        let mut state = State::default();
        assert!(verify_invitation_binding(&state, Some(&id), |_, _| panic!("no server")).is_err());
        state.record(Record {
            product: Product::Server,
            digest: "old".into(),
            directory: root.clone(),
            complete: true,
            engine: Some("podman".into()),
            provider: None,
        });
        assert!(
            verify_invitation_binding(&state, Some(&id), |directory, engine| {
                assert_eq!(directory, root);
                assert_eq!(engine, "podman");
                Ok(id.clone())
            })
            .is_ok()
        );
        assert!(
            verify_invitation_binding(&state, Some(&uuid::Uuid::new_v4().to_string()), |_, _| Ok(
                id.clone()
            ))
            .is_err()
        );
        assert!(
            verify_invitation_binding(&state, Some(&id), |_, _| Err("status unavailable".into()))
                .is_err()
        );
    }

    #[test]
    fn client_updates_preserve_registered_path_and_previous_contents() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let previous = root.join("registered-client");
        let staged = root.join("new");
        fs::create_dir_all(&previous).unwrap();
        fs::create_dir(&staged).unwrap();
        fs::write(previous.join("manifest.json"), b"old").unwrap();
        fs::write(
            previous.join("com.127vaults.connector.json"),
            b"approved-registration",
        )
        .unwrap();
        fs::write(staged.join("manifest.json"), b"new").unwrap();
        replace_staged(&staged, &previous, &root).unwrap();
        assert_eq!(fs::read(previous.join("manifest.json")).unwrap(), b"new");
        assert_eq!(
            fs::read(previous.join("com.127vaults.connector.json")).unwrap(),
            b"approved-registration"
        );
        let backup = fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("previous-")
            })
            .unwrap();
        assert_eq!(fs::read(backup.join("manifest.json")).unwrap(), b"old");
        assert!(replace_staged(&previous, &root, &root).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn state_retains_interrupted_upgrade_and_atomic_receipts() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let mut state = State::load(&root).unwrap();
        state.pending_upgrade = Some(root.join("new-server"));
        state.record(Record {
            product: Product::Server,
            digest: "old".into(),
            directory: root.join("old-server"),
            complete: true,
            engine: Some("podman".into()),
            provider: None,
        });
        state.save(&root).unwrap();
        let loaded = State::load(&root).unwrap();
        assert!(loaded.pending_upgrade.is_some());
        assert_eq!(loaded.records[0].digest, "old");
        fs::write(root.join("installation.json"), b"{}").unwrap();
        assert!(State::load(&root).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
