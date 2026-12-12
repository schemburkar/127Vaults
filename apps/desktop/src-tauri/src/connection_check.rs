use serde_json::{Value, json};
use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use vaults_cli::namespace::Namespace;

const HISTORY_FILE: &str = "connection-check.json";

fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis(),
    )
    .unwrap_or_default()
}

pub fn last_success(
    namespace: &Namespace,
    profile: &Path,
    address: &str,
    installation: &str,
) -> Option<u64> {
    let path = profile.join(HISTORY_FILE);
    namespace.validate_profile(&path).ok()?;
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(4097)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 4096 {
        return None;
    }
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    if value["address"].as_str() != Some(address)
        || value["installation"].as_str() != Some(installation)
    {
        return None;
    }
    value["lastSuccessful"]
        .as_u64()
        .filter(|&time| time > 0 && time <= now_ms())
}

pub fn record_success(
    namespace: &Namespace,
    profile: &Path,
    address: &str,
    installation: &str,
) -> u64 {
    let time = now_ms();
    let data = json!({"address": address, "installation": installation, "lastSuccessful": time});
    // History is optional. A local write failure cannot turn a successful check into a failure.
    let path = profile.join(HISTORY_FILE);
    if namespace.validate_profile(&path).is_ok()
        && let Ok(mut file) = atomic_write_file::AtomicWriteFile::open(path)
        && serde_json::to_writer(&mut file, &data).is_ok()
        && file.flush().is_ok()
    {
        let _ = file.commit();
    }
    time
}

pub fn license_read_only(value: &Value) -> Option<bool> {
    match value["mode"].as_str()? {
        "read-only" => Some(true),
        "active" | "missing" | "expired" | "revoked" | "invalid" | "blocked" => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_history_is_scoped_to_the_saved_address_and_installation() {
        let namespace = Namespace::parse("production", None).unwrap();
        let directory =
            std::env::temp_dir().join(format!("127v-connection-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        namespace.validate_profile(&directory).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let other_id = uuid::Uuid::new_v4().to_string();
        let address = "https://127.0.0.1:12780";
        assert_eq!(last_success(&namespace, &directory, address, &id), None);
        let time = record_success(&namespace, &directory, address, &id);
        assert_eq!(
            last_success(&namespace, &directory, address, &id),
            Some(time)
        );
        assert_eq!(
            last_success(&namespace, &directory, address, &other_id),
            None
        );
        assert_eq!(
            last_success(&namespace, &directory, "https://127.0.0.1:12790", &id),
            None
        );
        std::fs::remove_file(directory.join(HISTORY_FILE)).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
