//! CLI fixtures: no real credentials, engine or account operations.
use super::*;
use clap::Parser;

struct Fixture(PathBuf);
impl Fixture {
    fn new(contents: &str) -> Self {
        let root = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("127v-cli-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("settings.json");
        fs::write(&path, contents).unwrap();
        Self(path)
    }
    fn args(&self, extra: &[&str]) -> Args {
        let mut values = vec!["127vaults-install", "--config", self.0.to_str().unwrap()];
        values.extend_from_slice(extra);
        Args::try_parse_from(values).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(self.0.parent().unwrap()).unwrap();
    }
}
fn parsed(values: &[&str]) -> Args {
    let mut args =
        Args::try_parse_from(std::iter::once("127vaults-install").chain(values.iter().copied()))
            .unwrap();
    resolve(&mut args).unwrap();
    args
}

#[test]
fn commands_route_to_shared_engine_and_keep_legacy_aliases() {
    Args::command().debug_assert();
    let args = parsed(&[
        "install",
        "--components",
        "server,desktop",
        "--network",
        "local",
        "--dry-run",
    ]);
    assert_eq!(args.intent, Some(Intent::Host));
    assert_eq!(args.endpoint.as_deref(), Some("127.0.0.1"));
    assert!(args.plan);
    let args = parsed(&[
        "--components",
        "server",
        "--endpoint",
        "192.168.1.20",
        "--plan",
    ]);
    assert!(args.plan);
    assert_eq!(args.endpoint.as_deref(), Some("192.168.1.20"));
    assert_eq!(
        parsed(&[
            "join",
            "--components",
            "desktop",
            "--connection-file",
            "my vault.127vaults-server"
        ])
        .intent,
        Some(Intent::Join)
    );
    for (mode, expected) in [
        ("local", LocalServerAction::ThisComputer),
        ("lan", LocalServerAction::HomeNetwork),
        ("tailscale", LocalServerAction::Tailscale),
    ] {
        assert!(parsed(&["server", "network", mode]).local_server == Some(expected));
        assert!(parsed(&["--network", mode, "server", "network"]).local_server == Some(expected));
    }
    for (command, expected) in [
        ("setup", LocalServerAction::Setup),
        ("status", LocalServerAction::Status),
        ("start", LocalServerAction::Start),
    ] {
        assert!(parsed(&["server", command]).local_server == Some(expected));
    }
    assert!(parsed(&["server", "list"]).discover);
    assert!(parsed(&[]).intent.is_none());
}

#[test]
fn conflicts_and_invalid_addresses_fail_before_host_operations() {
    for values in [
        vec!["server", "status", "--components", "server"],
        vec!["server", "setup", "--yes"],
        vec!["server", "status", "--network", "lan"],
        vec!["server", "network", "local", "--address", "192.168.1.20"],
        vec!["server", "network", "lan", "--network", "tailscale"],
        vec!["install", "--network", "local", "--address", "192.168.1.20"],
        vec!["join", "--network", "local"],
        vec!["server", "status", "--backup-dir", "ignored"],
    ] {
        let mut args =
            Args::try_parse_from(std::iter::once("127vaults-install").chain(values)).unwrap();
        assert!(resolve(&mut args).is_err());
    }
    for address in ["8.8.8.8", "127.0.0.1", "192.168.1.20;command", "::1"] {
        let mut args = parsed(&[
            "install",
            "--components",
            "server",
            "--network",
            "lan",
            "--address",
            address,
        ]);
        assert!(complete_network_address(&mut args, false).is_err());
    }
    let mut args = parsed(&["server", "network", "lan", "--dry-run"]);
    assert!(complete_network_address(&mut args, true).is_err());
}

#[test]
fn config_is_bounded_versioned_and_does_not_echo_secrets() {
    for contents in [
        r#"{"schemaVersion":2}"#.to_owned(),
        r#"{"schemaVersion":1,"setupLink":"private-fixture-do-not-echo"}"#.to_owned(),
        r#"{"schemaVersion":1,"yes":true}"#.to_owned(),
        r#"{"schemaVersion":1,"engine":"unexpected"}"#.to_owned(),
        r#"{"schemaVersion":1,"extensionIds":["invalid"]}"#.to_owned(),
        r#"{"schemaVersion":1,"network":"tailscale","address":"192.168.1.2"}"#.to_owned(),
        " ".repeat(65537),
    ] {
        let fixture = Fixture::new(&contents);
        let error = resolve(&mut fixture.args(&[])).err().unwrap().to_string();
        assert!(!error.contains("private-fixture-do-not-echo"));
    }
}

#[test]
fn cli_overrides_config_and_config_paths_resolve_from_file_directory() {
    let fixture = Fixture::new(
        r#"{"schemaVersion":1,"components":["server"],"network":"lan","address":"192.168.1.20","directory":"my state"}"#,
    );
    let mut args = fixture.args(&["install", "--network", "local", "--components", "desktop"]);
    resolve(&mut args).unwrap();
    assert_eq!(args.components, vec![Product::Desktop]);
    assert_eq!(args.endpoint.as_deref(), Some("127.0.0.1"));
    assert_eq!(
        args.directory,
        Some(fixture.0.parent().unwrap().join("my state"))
    );
    let mut args = fixture.args(&[
        "install",
        "--address",
        "192.168.1.30",
        "--directory",
        "cli-relative",
    ]);
    resolve(&mut args).unwrap();
    assert_eq!(args.endpoint.as_deref(), Some("192.168.1.30"));
    assert_eq!(args.directory, Some(PathBuf::from("cli-relative")));
    let fixture = Fixture::new(r#"{"schemaVersion":1,"network":"lan","address":"192.168.1.20"}"#);
    let mut args = fixture.args(&["--tailscale"]);
    resolve(&mut args).unwrap();
    assert!(args.tailscale);
    assert!(args.endpoint.is_none());
    let mut args = fixture.args(&["server", "network", "tailscale"]);
    resolve(&mut args).unwrap();
    assert!(args.endpoint.is_none());
}

#[test]
fn server_preview_never_creates_locks_or_contacts_engine() {
    let fixture = Fixture::new("{}");
    let root = fixture.0.parent().unwrap();
    fs::write(
        root.join("installation.json"),
        serde_json::to_vec(&crate::State {
            format: 1,
            records: vec![crate::Record {
                product: Product::Server,
                digest: String::new(),
                directory: root.join("server"),
                complete: true,
                engine: None,
                provider: None,
            }],
            ..Default::default()
        })
        .unwrap(),
    )
    .unwrap();
    let args = parsed(&[
        "server",
        "network",
        "lan",
        "--address",
        "192.168.1.20",
        "--dry-run",
        "--directory",
        root.to_str().unwrap(),
    ]);
    preview_server(&args, args.local_server.unwrap()).unwrap();
    assert!(!root.join("installer.lock").exists());
    assert!(!root.join("runtime").exists());
    assert!(!root.join("server").exists());
}

#[test]
fn help_separates_common_options_and_explains_platforms() {
    let help = Args::command().render_long_help().to_string();
    for expected in [
        "Windows PowerShell",
        "Linux",
        "macOS",
        "--dry-run",
        "--help-advanced",
        "--network",
    ] {
        assert!(help.contains(expected));
    }
    assert!(!help.contains("--backup-key-file"));
    assert!(!help.contains("--replace-lost-server"));
    for command in [
        vec!["install", "--help"],
        vec!["join", "--help"],
        vec!["server", "--help"],
        vec!["server", "network", "--help"],
    ] {
        let error = Args::try_parse_from(std::iter::once("127vaults-install").chain(command))
            .err()
            .unwrap();
        assert_eq!(error.kind(), clap::error::ErrorKind::DisplayHelp);
        assert!(error.to_string().contains("Examples"));
    }
}
