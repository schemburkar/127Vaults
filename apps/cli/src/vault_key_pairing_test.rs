//! Approval-based replacement restores only the encrypted envelope, not a transmitted root.
use crate::{TrustArgs, agent, namespace};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};

struct ProfileCleanup(PathBuf);
impl Drop for ProfileCleanup {
    fn drop(&mut self) {
        let _ = agent::call(&self.0, "logout", json!({}));
        if let Ok(device) = crate::file_profile_value(&self.0.join("device.conf"), "device_id")
            && let Ok(server) = crate::profile_value(&self.0, "server_id")
            && let Ok(service) = namespace::service("127Vaults device identity")
            && let Ok(entry) = keyring::Entry::new(&service, &format!("{server}:{device}"))
        {
            let _ = entry.delete_credential();
        }
    }
}

fn exchange_peer_anchors(owner: &Path, profile: &Path) {
    // Test-only trusted direct device channel: the expected fingerprint is
    // obtained from the owner, independently of any server-supplied history.
    let owner_anchor = agent::call(owner, "peer.export", json!({})).unwrap();
    assert!(
        agent::call(
            profile,
            "peer.import",
            json!({"peer_anchor":owner_anchor["anchor"],"fingerprint":"0".repeat(64)})
        )
        .is_err()
    );
    agent::call(
        profile,
        "peer.import",
        json!({"peer_anchor":owner_anchor["anchor"],"fingerprint":owner_anchor["fingerprint"]}),
    )
    .unwrap();
    let recipient_anchor = agent::call(profile, "peer.export", json!({})).unwrap();
    agent::call(owner,"peer.import",json!({"peer_anchor":recipient_anchor["anchor"],"fingerprint":recipient_anchor["fingerprint"]})).unwrap();
    agent::call(profile, "sync", json!({})).unwrap();
}

#[allow(clippy::too_many_arguments)]
fn pair_and_read(
    owner: &Path,
    profile: &Path,
    binary: &Path,
    username: &str,
    secret: &str,
    password: &[u8],
    vault: &str,
    expected: &str,
) -> String {
    assert!(!profile.exists());
    let origin = crate::profile_value(owner, "url").unwrap();
    let server = crate::profile_value(owner, "server_id").unwrap();
    let mut trust = TrustArgs {
        url: origin,
        ca: owner.join("installation-ca.pem"),
        server_id: uuid::Uuid::new_v4().to_string(),
        tailscale_name: None,
        tailscale_ip: false,
        config_dir: profile.into(),
    };
    assert!(
        crate::establish_trust(&trust)
            .unwrap_err()
            .contains("identity mismatch")
    );
    assert!(!profile.join("trust.conf").exists());
    trust.server_id = server;
    crate::establish_trust(&trust).unwrap();
    let _cleanup = ProfileCleanup(profile.into());
    let (tx, rx) = mpsc::channel();
    let child_profile = profile.to_owned();
    let name = username.to_owned();
    let task = std::thread::spawn(move || {
        crate::enroll_device_with_status(&child_profile, &name, |code| {
            tx.send(code.to_owned()).unwrap();
        })
    });
    let code = rx.recv_timeout(Duration::from_secs(15)).unwrap();
    let review = agent::call(owner, "device.inspect", json!({"code":code})).unwrap();
    let mut approval = json!({"code":code,"enrollment_id":review["enrollmentId"],"device_id":uuid::Uuid::new_v4().to_string(),"fingerprint":review["fingerprint"]});
    assert!(agent::call(owner, "device.approve", approval.clone()).is_err());
    approval["device_id"] = review["deviceId"].clone();
    agent::call(owner, "device.approve", approval.clone()).unwrap();
    task.join().unwrap().unwrap();
    assert!(agent::call(owner, "device.approve", approval).is_err());
    // A valid CA must not let login rebind a recipient to another installation.
    let trust_file = profile.join("trust.conf");
    let pinned = fs::read_to_string(&trust_file).unwrap();
    let altered = pinned
        .lines()
        .map(|line| {
            if line.starts_with("server_id=") {
                format!("server_id={}", uuid::Uuid::new_v4())
            } else {
                line.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    fs::write(&trust_file, altered).unwrap();
    let mismatch = agent::start_with_executable(binary, profile, username, secret, password, false)
        .unwrap_err();
    assert!(
        mismatch.contains("authentication binding mismatch"),
        "wrong installation rejection: {mismatch}"
    );
    fs::write(&trust_file, pinned).unwrap();
    agent::start_with_executable(binary, profile, username, secret, password, false).unwrap();
    assert!(
        agent::call(profile, "sync", json!({}))
            .unwrap_err()
            .contains("PQ trust anchor required")
    );
    exchange_peer_anchors(owner, profile);
    let output = std::process::Command::new(binary)
        .args([
            "item",
            "get",
            "TLS fixture item",
            "--vault",
            vault,
            "--password",
            "password",
            "--config-dir",
        ])
        .arg(profile)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "native read failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let plaintext = zeroize::Zeroizing::new(String::from_utf8(output.stdout).unwrap());
    assert_eq!(plaintext.trim(), expected);
    let wrong = hex::encode(vaults_crypto::passkey::generate_seed().unwrap().as_slice());
    assert!(crate::client::unlock_offline(profile, username, &wrong, password).is_err());
    agent::call(profile, "logout", json!({})).unwrap();
    let started = Instant::now();
    while profile.join("agent.conf").exists() {
        assert!(started.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(20));
    }
    crate::file_profile_value(&profile.join("device.conf"), "device_id").unwrap()
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn verify(
    owner: &Path,
    binary: &Path,
    username: &str,
    secret: &str,
    password: &[u8],
    vault: &str,
    expected: &str,
) {
    let root = namespace::Namespace::current().unwrap().root().unwrap();
    let second = root.join("second-client");
    let old = pair_and_read(
        owner, &second, binary, username, secret, password, vault, expected,
    );
    agent::call(owner, "device.revoke", json!({"device_id":old})).unwrap();
    // Simulate losing the second local profile. Recovery uses the surviving owner
    // and a new recipient identity; it does not reuse an approval or export root bytes.
    fs::remove_dir_all(&second).unwrap();
    let replacement = pair_and_read(
        owner, &second, binary, username, secret, password, vault, expected,
    );
    assert_ne!(replacement, old);
    println!("PQC_VAULT_KEYS_PAIR_SYNC_RECOVER_READ_SUCCEEDED");
}
