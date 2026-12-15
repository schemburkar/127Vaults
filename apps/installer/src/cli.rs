//! Public command interface, with compatibility mapping to the shared installer engine.
#[cfg(test)]
#[path = "cli_tests.rs"]
mod tests;
use crate::{Args, LocalServerAction, journey::Intent};
use clap::{CommandFactory, FromArgMatches};
use serde::Deserialize;
use std::{fs, io::Read, path::PathBuf};
use vaults_installer::{Product, Result};

#[derive(Clone, Copy, Debug, PartialEq, Eq, clap::ValueEnum, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    #[value(alias = "this-computer")]
    #[serde(alias = "this-computer")]
    Local,
    #[value(alias = "home-network")]
    #[serde(alias = "home-network")]
    Lan,
    Tailscale,
}

#[derive(clap::Subcommand)]
pub enum InstallCommand {
    /// Install or update selected packages. Prompts for your private Manage setup link.
    #[command(
        after_help = "Examples:\n  Windows PowerShell: .\\127vaults-install.exe install --components server,desktop\n  Linux/macOS:        ./127vaults-install install --components server,desktop\n  Preview only:       ./127vaults-install install --config ./install.json --dry-run\n\nUse --network for a fresh server. Change an installed server with server network instead.\nPackage selection and a setup link are required for unattended --yes runs."
    )]
    Install,
    /// Install clients for an existing server, using a connection file and client download link.
    #[command(
        after_help = "Examples:\n  Windows PowerShell: .\\127vaults-install.exe join --connection-file \"$HOME\\Downloads\\server.127vaults-server\"\n  Linux/macOS:        ./127vaults-install join --connection-file \"$HOME/Downloads/server.127vaults-server\"\n\nThe connection file is a local file, not a URL. Paste the separate client-only download link at the hidden prompt.\nJoin installs client apps, never a new server. Use --components desktop,cli to select clients explicitly."
    )]
    Join,
    /// Manage the server saved on this computer. No Manage setup link is needed.
    #[command(
        after_help = "Examples (use .\\127vaults-install.exe in PowerShell):\n  ./127vaults-install server setup\n  ./127vaults-install server status\n  ./127vaults-install server network lan --address 192.168.1.20\n  ./127vaults-install server network tailscale\n\nThese commands use the existing server identity, engine and licence. They do not install a client or replace a lost host."
    )]
    Server {
        #[command(subcommand)]
        action: ServerCommand,
    },
}

#[derive(clap::Subcommand)]
pub enum ServerCommand {
    /// Interactive local admin, CA trust, first owner, and optional additional-user email setup.
    Setup,
    /// Show the saved server's runtime and licence status.
    Status,
    /// Start the saved server with its existing identity and settings.
    Start,
    /// List published local servers without changing them or requiring a setup link.
    List,
    /// Add access through local, LAN, or Tailscale networking, preserving existing access.
    #[command(
        after_help = "Examples (use .\\127vaults-install.exe in PowerShell):\n  ./127vaults-install server network local\n  ./127vaults-install server network lan --address 192.168.1.20\n  ./127vaults-install server network tailscale\n  ./127vaults-install server network lan --address 192.168.1.20 --dry-run\n\nLAN needs this computer's private IPv4 address and an engine able to publish it. Tailscale must already be installed and signed in.\nExisting listeners are retained. --dry-run describes the requested operation; it does not test networking or contact the engine."
    )]
    Network {
        /// Requested access mode; alternatively use --network.
        #[arg(value_enum)]
        mode: Option<Network>,
    },
}

pub fn parse() -> Args {
    let matches = Args::command().get_matches();
    let mut args = Args::from_arg_matches(&matches).unwrap_or_else(|error| error.exit());
    // Ambient installation credentials must not prevent link-free local management.
    if matches.subcommand_name() == Some("server")
        && matches.value_source("invitation") == Some(clap::parser::ValueSource::EnvVariable)
    {
        args.invitation = None;
    }
    args
}

pub fn advanced_help() -> Result<()> {
    let mut command = Args::command();
    let ids: Vec<_> = command
        .get_arguments()
        .filter(|arg| arg.get_id() != "prepare_replacement")
        .map(|arg| arg.get_id().clone())
        .collect();
    for id in ids {
        command = command.mut_arg(id, |arg| arg.hide(false));
    }
    command = command.after_help(include_str!("cli-advanced-help.txt"));
    command.print_long_help()?;
    println!();
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    schema_version: u32,
    #[serde(default)]
    components: Vec<Product>,
    network: Option<Network>,
    address: Option<String>,
    engine: Option<String>,
    directory: Option<PathBuf>,
    connection_file: Option<PathBuf>,
    from: Option<PathBuf>,
    hostname: Option<String>,
    compose_provider: Option<PathBuf>,
    backup_key_file: Option<PathBuf>,
    backup_dir: Option<PathBuf>,
    no_install_prerequisites: Option<bool>,
    server_url: Option<String>,
    #[serde(default)]
    extension_ids: Vec<String>,
    extension_host: Option<PathBuf>,
}

fn read_settings_file(path: &std::path::Path) -> Result<Vec<u8>> {
    let metadata = fs::metadata(path).map_err(|error| {
        format!(
            "Could not read installer settings {}: {error}. Check --config points to a readable JSON file.",
            path.display()
        )
    })?;
    if !metadata.is_file() {
        return Err("Use --config with a regular JSON settings file, or omit it to enter settings interactively.".into());
    }
    if metadata.len() > 65536 {
        return Err(
            "Installer settings exceed 64 KiB. Keep only the fields shown by --help-advanced."
                .into(),
        );
    }
    let mut bytes = Vec::new();
    fs::File::open(path).and_then(|file| file.take(65537).read_to_end(&mut bytes))
        .map_err(|error| format!("Could not load installer settings: {error}. Check that your account can read the selected file."))?;
    if bytes.len() > 65536 {
        return Err(
            "Installer settings exceed 64 KiB. Keep only the fields shown by --help-advanced."
                .into(),
        );
    }
    Ok(bytes)
}

fn apply_settings(args: &mut Args) -> Result<()> {
    let Some(path) = &args.config else {
        return Ok(());
    };
    let bytes = read_settings_file(path)?;
    let mut settings: Settings = serde_json::from_slice(&bytes).map_err(|error| format!(
        "Invalid installer settings at line {}, column {}. Use schemaVersion 1 and the fields in --help-advanced. Secrets and confirmation flags are not allowed in this file", error.line(), error.column()))?;
    if settings.schema_version != 1 {
        return Err("Unsupported installer settings schemaVersion; expected 1".into());
    }
    if settings
        .engine
        .as_deref()
        .is_some_and(|engine| !matches!(engine, "docker" | "podman"))
    {
        return Err("Settings engine must be docker or podman".into());
    }
    if settings.network == Some(Network::Local)
        && settings
            .address
            .as_deref()
            .is_some_and(|address| !matches!(address, "127.0.0.1" | "localhost"))
        || settings.network == Some(Network::Tailscale) && settings.address.is_some()
    {
        return Err("Settings address conflicts with the selected network".into());
    }
    let base = std::path::absolute(path)?
        .parent()
        .ok_or("Settings file has no parent directory")?
        .to_path_buf();
    for path in [
        &mut settings.directory,
        &mut settings.connection_file,
        &mut settings.from,
        &mut settings.compose_provider,
        &mut settings.backup_key_file,
        &mut settings.backup_dir,
        &mut settings.extension_host,
    ]
    .into_iter()
    .flatten()
    {
        if path.is_relative() {
            *path = base.join(&*path);
        }
    }
    // CLI values override matching file fields; explicitly changing mode also drops an irrelevant file address.
    let explicit_network = args
        .network
        .or(args.tailscale.then_some(Network::Tailscale));
    if args.components.is_empty() {
        args.components = settings.components;
    }
    if args.network.is_none() && !args.tailscale {
        args.network = settings.network;
    }
    if args.endpoint.is_none()
        && !explicit_network
            .is_some_and(|network| network != Network::Lan && Some(network) != settings.network)
    {
        args.endpoint = settings.address;
    }
    macro_rules! fill { ($($field:ident),+ $(,)?) => { $(if args.$field.is_none() { args.$field = settings.$field; })+ }; }
    fill!(
        engine,
        directory,
        connection_file,
        from,
        hostname,
        compose_provider,
        backup_key_file,
        backup_dir,
        server_url,
        extension_host
    );
    if args.extension_ids.is_empty() {
        args.extension_ids = settings.extension_ids;
    }
    for id in &args.extension_ids {
        crate::extension_setup::parse_id(id)?;
    }
    args.no_install_prerequisites |= settings.no_install_prerequisites.unwrap_or(false);
    Ok(())
}

#[allow(clippy::too_many_lines)] // Explicit compatibility routing and mutually exclusive operation checks.
pub fn resolve(args: &mut Args) -> Result<()> {
    if let Some(InstallCommand::Server {
        action: ServerCommand::Network { mode: Some(mode) },
    }) = &args.command
    {
        if args.network.is_some_and(|network| network != *mode) {
            return Err("The positional network mode conflicts with --network".into());
        }
        args.network = Some(*mode);
    }
    apply_settings(args)?;
    if args.review_setup && args.plan {
        return Err("Checklist review is interactive and cannot be combined with --dry-run".into());
    }
    let Some(command) = args.command.take() else {
        return resolve_install_network(args);
    };
    match command {
        InstallCommand::Install | InstallCommand::Join => {
            let intent = if matches!(command, InstallCommand::Join) {
                Intent::Join
            } else {
                Intent::Host
            };
            if args.local_server.is_some()
                || args.discover
                || args.review_setup
                || args.intent.is_some_and(|existing| existing != intent)
            {
                return Err("Choose one operation: install, join, or server. Do not combine it with a different legacy action".into());
            }
            if intent == Intent::Join
                && (args.network.is_some()
                    || args.endpoint.is_some()
                    || args.tailscale
                    || args.hostname.is_some())
            {
                return Err("join uses the connection file's server address; network options configure a server installation".into());
            }
            args.intent = Some(intent);
            resolve_install_network(args)
        }
        InstallCommand::Server { action } => {
            if args.local_server.is_some()
                || args.invitation.is_some()
                || args.from.is_some()
                || args.intent.is_some()
                || !args.components.is_empty()
                || args.connection_file.is_some()
                || args.hostname.is_some()
                || args.keep_existing_license
                || args.server_url.is_some()
                || !args.extension_ids.is_empty()
                || args.extension_host.is_some()
                || args.review_setup
                || args.discover
                || args.prepare_replacement
                || args.backup_key_file.is_some()
                || args.backup_dir.is_some()
                || args.compose_provider.is_some()
                || args.no_install_prerequisites
            {
                return Err("server commands use saved local settings. Omit package selection, connection files, setup links and fresh-install options".into());
            }
            if !matches!(action, ServerCommand::Network { .. })
                && (args.network.is_some() || args.endpoint.is_some() || args.tailscale)
            {
                return Err("Use server network to change access; omit network options for setup, status, start or list".into());
            }
            args.local_server = Some(match action {
                ServerCommand::Setup => {
                    if args.yes && !args.plan {
                        return Err("server setup is interactive; --yes cannot supply passwords or approve certificate trust".into());
                    }
                    LocalServerAction::Setup
                }
                ServerCommand::Status => LocalServerAction::Status,
                ServerCommand::Start => LocalServerAction::Start,
                ServerCommand::List => {
                    args.discover = true;
                    return Ok(());
                }
                ServerCommand::Network { mode } => {
                    if mode.is_some() && args.network.is_some() && mode != args.network {
                        return Err("The positional network mode conflicts with --network".into());
                    }
                    let network = mode
                        .or(args.network)
                        .ok_or("Choose server network local, lan or tailscale")?;
                    if args.tailscale && network != Network::Tailscale {
                        return Err("Legacy --tailscale conflicts with the selected network".into());
                    }
                    args.network = Some(network);
                    match network {
                        Network::Local => {
                            if args.endpoint.is_some() {
                                return Err("local networking does not take --address".into());
                            }
                            LocalServerAction::ThisComputer
                        }
                        Network::Lan => LocalServerAction::HomeNetwork,
                        Network::Tailscale => {
                            if args.endpoint.is_some() {
                                return Err(
                                    "Tailscale discovers its address; omit --address".into()
                                );
                            }
                            LocalServerAction::Tailscale
                        }
                    }
                }
            });
            Ok(())
        }
    }
}

fn resolve_install_network(args: &mut Args) -> Result<()> {
    match args.network {
        Some(Network::Local) => {
            if args.tailscale
                || args
                    .endpoint
                    .as_deref()
                    .is_some_and(|address| !matches!(address, "127.0.0.1" | "localhost"))
            {
                return Err(
                    "local networking conflicts with --address or legacy --tailscale".into(),
                );
            }
            args.endpoint = Some("127.0.0.1".into());
        }
        Some(Network::Lan) if args.tailscale => {
            return Err("LAN networking conflicts with legacy --tailscale".into());
        }
        Some(Network::Tailscale) => {
            if args.endpoint.is_some() {
                return Err("Tailscale discovers its address; omit --address".into());
            }
            args.tailscale = true;
        }
        _ => {}
    }
    Ok(())
}

pub fn complete_network_address(args: &mut Args, interactive: bool) -> Result<()> {
    let interactive = interactive && !args.yes && !args.plan;
    if args.network != Some(Network::Lan) {
        return Ok(());
    }
    if args.local_server.is_none() && !args.components.contains(&Product::Server) {
        return Err("--network applies to a server installation, not client apps".into());
    }
    if args.endpoint.is_none() {
        if !interactive {
            return Err(
                "LAN networking requires --address with this server's private IPv4 address".into(),
            );
        }
        args.endpoint = Some(crate::journey::prompt_text(
            "Private IPv4 address of this server (for example 192.168.1.20)",
            "",
            |value| {
                private_address(value)
                    .then_some(())
                    .ok_or("Enter this computer's private LAN IPv4 address")
            },
        )?);
    }
    if !args.endpoint.as_deref().is_some_and(private_address) {
        return Err("LAN --address must be this computer's private IPv4 address".into());
    }
    Ok(())
}

pub fn preview_server(args: &Args, action: LocalServerAction) -> Result<()> {
    let root = crate::local_installer_root(args)?;
    let state = crate::State::load(&root)?;
    if state.pending_upgrade.is_some() {
        return Err("An interrupted upgrade needs recovery before local server maintenance".into());
    }
    let record = state
        .records
        .iter()
        .find(|record| record.product == Product::Server && record.complete)
        .ok_or("No completed server installation was recorded here")?;
    crate::namespace::Namespace::current()?.validate_profile(&record.directory)?;
    let operation = match action {
        LocalServerAction::Setup => "finish local administration, CA trust and owner setup",
        LocalServerAction::Status => "query server status",
        LocalServerAction::Start => "start the saved server",
        LocalServerAction::ThisComputer => "add local access, retaining existing listeners",
        LocalServerAction::HomeNetwork => "add LAN access, retaining existing listeners",
        LocalServerAction::Tailscale => "add Tailscale access, retaining existing listeners",
    };
    println!(
        "Preview: {operation}\nSaved server: {}",
        record.directory.display()
    );
    if let Some(address) = &args.endpoint {
        println!("Requested address: {address}");
    }
    println!("No changes made. Runtime, permissions and network readiness were not checked.");
    Ok(())
}

fn private_address(value: &str) -> bool {
    value
        .parse::<std::net::Ipv4Addr>()
        .is_ok_and(|address| address.is_private())
}
