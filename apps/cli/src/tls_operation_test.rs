//! Disposable direct-server acceptance, using production Session and OS key storage.
use crate::{TrustArgs, agent, namespace};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

struct Cleanup(keyring::Entry, PathBuf, PathBuf);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = agent::call(&self.1, "logout", serde_json::json!({}));
        let _ = self.0.delete_credential();
        let started = Instant::now();
        while self.1.join("agent.conf").exists() && started.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        if namespace::Namespace::current().is_ok_and(|n| {
            n.id().starts_with("test-tls-") && n.root().is_ok_and(|root| root == self.2)
        }) {
            let _ = fs::remove_dir_all(&self.2);
        }
    }
}

#[test]
#[ignore = "run through pqc-transport.mjs --operation"]
// Keep the ordered positive/negative lifecycle visible in this acceptance fixture.
#[allow(clippy::too_many_lines)]
fn authenticated_operation_and_same_profile_downgrade() {
    let directory = PathBuf::from(std::env::var_os("PQC_FIXTURE_PROFILE").unwrap());
    let value: serde_json::Value =
        serde_json::from_slice(&fs::read(directory.join("native-account.json")).unwrap()).unwrap();
    let field = |name: &str| value[name].as_str().unwrap().to_owned();
    let isolated = namespace::Namespace::current().unwrap();
    assert!(isolated.id().starts_with("test-tls-"));
    let isolated_root = isolated.root().unwrap();
    let profile = isolated_root.join("cli");
    assert!(!profile.exists());
    crate::establish_trust(&TrustArgs {
        url: field("origin"),
        ca: directory.join("installation-ca.pem"),
        server_id: field("tenant"),
        tailscale_name: None,
        tailscale_ip: false,
        config_dir: profile.clone(),
    })
    .unwrap();
    fs::write(
        profile.join("device.conf"),
        format!(
            "version=1\ndevice_id={}\nserver_id={}\nusername={}\n",
            field("deviceId"),
            field("tenant"),
            field("username")
        ),
    )
    .unwrap();
    let seed = zeroize::Zeroizing::new(URL_SAFE_NO_PAD.decode(field("seed")).unwrap());
    let entry = keyring::Entry::new(
        &namespace::service("127Vaults device identity").unwrap(),
        &format!("{}:{}", field("tenant"), field("deviceId")),
    )
    .unwrap();
    assert!(matches!(entry.get_secret(), Err(keyring::Error::NoEntry)));
    entry.set_secret(&seed).unwrap();
    let _cleanup = Cleanup(entry, profile.clone(), isolated_root);
    let secret = zeroize::Zeroizing::new(field("secret"));
    let password = zeroize::Zeroizing::new(field("password"));
    let binary = PathBuf::from(std::env::var_os("PQC_FIXTURE_CLIENT_BIN").unwrap());
    let start_agent = || {
        agent::start_with_executable(
            &binary,
            &profile,
            &field("username"),
            &secret,
            password.as_bytes(),
            false,
        )
    };
    let stop_agent = || {
        agent::call(&profile, "logout", serde_json::json!({})).unwrap();
        let started = Instant::now();
        while profile.join("agent.conf").exists() {
            assert!(started.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let run_cli = |args: &[&str]| {
        let output = std::process::Command::new(&binary)
            .args(args)
            .arg("--config-dir")
            .arg(&profile)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "CLI command failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    };
    start_agent().unwrap();
    let vault: serde_json::Value =
        serde_json::from_str(&run_cli(&["vault", "create", "Synthetic TLS vault"])).unwrap();
    let vault_id = vault["vaultId"].as_str().unwrap();
    let input = directory.join("item-input.json");
    fs::write(&input,serde_json::to_vec(&serde_json::json!({"title":"TLS fixture item","website":"https://example.invalid","username":"synthetic","password":field("itemSecret")})).unwrap()).unwrap();
    run_cli(&[
        "item",
        "create",
        "--vault",
        vault_id,
        "--json",
        &format!("@{}", input.display()),
    ]);
    stop_agent();
    fs::remove_dir_all(profile.join("replicas")).unwrap();
    start_agent().unwrap();
    let read = zeroize::Zeroizing::new(run_cli(&[
        "item",
        "get",
        "TLS fixture item",
        "--vault",
        vault_id,
        "--password",
        "password",
    ]));
    assert_eq!(read.trim(), field("itemSecret"));
    if std::env::var("PQC_FIXTURE_VAULT_KEYS").as_deref() == Ok("1") {
        crate::vault_key_pairing_test::verify(
            &profile,
            &binary,
            &field("username"),
            &secret,
            password.as_bytes(),
            vault_id,
            &field("itemSecret"),
        );
    }
    stop_agent();
    println!("PQC_AUTHENTICATED_OPERATION_SUCCEEDED");
    let started = Instant::now();
    while !directory.join("classical-ready").exists() {
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "classical restart timed out"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    let Err(error) = start_agent() else {
        panic!("Classical-only peer accepted")
    };
    assert!(
        error.contains("required hybrid PQ TLS"),
        "expected TLS policy error: {error}"
    );
    println!("PQC_CLASSICAL_REJECTED: {error}");
}
