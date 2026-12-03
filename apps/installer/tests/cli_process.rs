//! Executable checks use isolated state and synthetic environment credentials.
use std::{fs, path::PathBuf, process::Command};

struct StateFixture(PathBuf);
impl StateFixture {
    fn new() -> Self {
        let root = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("127v-cli-process-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("installation.json"), serde_json::to_vec(&serde_json::json!({
            "format": 1,
            "records": [{"product":"server", "digest":"fixture", "directory":root.join("absent server"), "complete":true, "engine":"docker", "provider":null}]
        })).unwrap()).unwrap();
        Self(root)
    }
    fn command(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_127vaults-install"));
        command
            .env("VAULTS_NAMESPACE", "production")
            .env_remove("VAULTS_TEST_INSTANCE");
        command.args(["--directory", self.0.to_str().unwrap()]);
        command
    }
}
impl Drop for StateFixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn server_preview_ignores_ambient_links_and_leaves_state_untouched() {
    let fixture = StateFixture::new();
    let state = fs::read(fixture.0.join("installation.json")).unwrap();
    let secret = uuid::Uuid::new_v4().to_string();
    for action in [
        vec!["server", "list", "--dry-run"],
        vec!["server", "status", "--dry-run"],
        vec![
            "server",
            "network",
            "lan",
            "--address",
            "192.168.1.20",
            "--dry-run",
        ],
    ] {
        let result = fixture
            .command()
            .env("VAULTS_INSTALL_SETUP_LINK", &secret)
            .env("VAULTS_INSTALL_INVITATION", &secret)
            .args(action)
            .output()
            .unwrap();
        if cfg!(debug_assertions) {
            assert!(!result.status.success());
            assert!(
                String::from_utf8_lossy(&result.stderr)
                    .contains("Debug builds cannot use the production namespace")
            );
            continue;
        }
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let output = String::from_utf8_lossy(&result.stdout);
        assert!(output.contains("No changes made"));
        assert!(!output.contains(&secret));
    }
    assert_eq!(
        fs::read(fixture.0.join("installation.json")).unwrap(),
        state
    );
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
}

#[test]
fn executable_advanced_help_and_join_errors_are_actionable() {
    let fixture = StateFixture::new();
    let result = fixture.command().arg("--help-advanced").output().unwrap();
    assert!(result.status.success());
    let help = String::from_utf8_lossy(&result.stdout);
    for text in [
        "--backup-key-file",
        "schemaVersion",
        "PowerShell",
        "Linux/macOS",
    ] {
        assert!(help.contains(text));
    }
    assert!(!help.contains("--replace-lost-server"));
    let result = fixture
        .command()
        .args(["join", "--network", "local"])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(
        String::from_utf8_lossy(&result.stderr)
            .contains("join uses the connection file's server address")
    );
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 1);
}
