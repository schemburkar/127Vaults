//! Allowlist the local status fields that can appear in an offline review.
//! In particular, never forward raw service errors, profile paths or item data.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    online: bool,
    vault_count: u64,
    active_vault_count: u64,
    pending: u64,
    conflicts: u64,
    sync_errors: u64,
    unverified_acknowledgements: u64,
    peer_trust_required: bool,
    offline_record_present: bool,
    last_verified_sync_at: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Review {
    #[serde(flatten)]
    snapshot: Snapshot,
    oldest_sync_age_seconds: Option<u64>,
    actions: Vec<&'static str>,
    manual_test: &'static str,
}

const MANUAL_TEST: &str = "Before leaving, confirm you have your unlock credentials. Keep your current device, disconnect from the network and try unlocking a recent item in each vault you need. Reconnect if anything is missing.";

fn review(value: Value, now: u64) -> Result<Review, String> {
    let snapshot: Snapshot = serde_json::from_value(value)
        .map_err(|_| "Incomplete local status. Update the client and unlock again.")?;
    if snapshot.active_vault_count > snapshot.vault_count
        || snapshot.sync_errors > snapshot.vault_count
    {
        return Err("Local status is inconsistent. Reconnect and retry.".into());
    }
    let oldest_sync_age_seconds = snapshot
        .last_verified_sync_at
        .filter(|at| *at > 0)
        .and_then(|at| now.checked_sub(at));
    let mut actions = Vec::new();
    if snapshot.peer_trust_required {
        actions.push("Review the server identity with your administrator before reconnecting.");
    }
    if !snapshot.offline_record_present {
        actions.push("No local unlock record was found. Complete an online unlock on this device.");
    }
    if snapshot.active_vault_count == 0 {
        actions.push("No active local vaults were found. Connect and sync the vaults you need.");
    } else if oldest_sync_age_seconds.is_none() {
        actions.push("A verified sync time is missing or ahead of the local clock. Check the time and sync again.");
    }
    if snapshot.conflicts > 0 {
        actions.push(
            "Review conflicting changes before switching devices. Keep the current local copy.",
        );
    }
    if snapshot.unverified_acknowledgements > 0 {
        actions.push("Some changes still need verified server history. Reconnect to the trusted server and sync.");
    }
    if snapshot.sync_errors > 0 {
        actions
            .push("Some vaults reported sync errors. Retry sync and review any remaining errors.");
    }
    if snapshot.pending > 0 {
        actions.push(
            "Queued changes may be present only here. Sync this device before relying on another.",
        );
    }
    if !snapshot.online {
        actions.push("This session is offline. Reconnect to receive changes from other devices.");
    }
    Ok(Review {
        snapshot,
        oldest_sync_age_seconds,
        actions,
        manual_test: MANUAL_TEST,
    })
}

fn describe(report: &Review) -> String {
    let state = &report.snapshot;
    let age = match report.oldest_sync_age_seconds {
        None => "unavailable".to_owned(),
        Some(0..=59) => "less than one minute ago".to_owned(),
        Some(seconds) if seconds < 3600 => format!("{} min ago", seconds / 60),
        Some(seconds) if seconds < 86400 => format!("{} h ago", seconds / 3600),
        Some(seconds) => format!("{} d ago", seconds / 86400),
    };
    let mut lines = vec![
        "Offline preparation".to_owned(),
        format!(
            "Session: {}",
            if state.online { "online" } else { "offline" }
        ),
        format!("Active local vaults: {}", state.active_vault_count),
        format!("Oldest verified sync across local copies: {age}"),
        format!(
            "Local unlock record: {}",
            if state.offline_record_present {
                "present, not tested"
            } else {
                "unavailable"
            }
        ),
        format!("Queued changes: {}", state.pending),
        format!("Conflicts: {}", state.conflicts),
        format!("Vaults with sync errors: {}", state.sync_errors),
        format!(
            "Awaiting verified history: {}",
            state.unverified_acknowledgements
        ),
    ];
    if report.actions.is_empty() {
        lines.push(
            "No outstanding issues reported locally. Sync again before disconnecting.".into(),
        );
    }
    lines.extend(report.actions.iter().map(|step| format!("- {step}")));
    lines.push(report.manual_test.into());
    lines.join("\n")
}

pub(crate) fn render(value: Value, json: bool) -> Result<String, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "system clock is invalid")?
        .as_secs();
    let report = review(value, now)?;
    if json {
        serde_json::to_string(&report).map_err(|_| "could not encode offline review".into())
    } else {
        Ok(describe(&report))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot() -> Value {
        json!({
            "online": true, "vaultCount": 2, "activeVaultCount": 1,
            "pending": 0, "conflicts": 0, "syncErrors": 0,
            "unverifiedAcknowledgements": 0, "peerTrustRequired": false,
            "offlineRecordPresent": true, "lastVerifiedSyncAt": 100,
            "offlineReason": "private fixture detail",
            "items": [{"title": "private fixture title"}]
        })
    }

    #[test]
    fn reports_redact_extra_fields_and_require_manual_unlock_test() {
        let report = review(snapshot(), 3700).unwrap();
        assert_eq!(report.oldest_sync_age_seconds, Some(3600));
        assert!(report.actions.is_empty());
        let summary = describe(&report);
        assert!(summary.contains("1 h ago"));
        assert!(summary.contains("not tested"));
        for output in [summary, serde_json::to_string(&report).unwrap()] {
            assert!(!output.contains("private fixture"));
            assert!(output.contains("try unlocking"));
            assert!(!output.contains("offlineReason"));
        }
    }

    #[test]
    fn future_unknown_and_zero_timestamps_do_not_claim_a_recent_sync() {
        for time in [json!(101), Value::Null, json!(0)] {
            let mut data = snapshot();
            data["lastVerifiedSyncAt"] = time;
            let report = review(data, 100).unwrap();
            assert_eq!(report.oldest_sync_age_seconds, None);
            assert!(describe(&report).contains("clock"));
        }
    }

    #[test]
    fn multiple_problems_are_reported_together() {
        let mut data = snapshot();
        for key in [
            "pending",
            "conflicts",
            "syncErrors",
            "unverifiedAcknowledgements",
        ] {
            data[key] = json!(1);
        }
        data["activeVaultCount"] = json!(0);
        data["peerTrustRequired"] = json!(true);
        data["offlineRecordPresent"] = json!(false);
        data["online"] = json!(false);
        let report = review(data, 500).unwrap();
        assert_eq!(report.actions.len(), 8);
        let text = describe(&report);
        for phrase in [
            "server identity",
            "No local unlock",
            "No active local",
            "conflicting",
            "verified server history",
            "sync errors",
            "only here",
            "session is offline",
        ] {
            assert!(text.contains(phrase), "{phrase}");
        }
    }

    #[test]
    fn rejects_incomplete_or_corrupt_snapshots() {
        assert!(review(json!({}), 500).is_err());
        for (key, invalid) in [
            ("online", json!("yes")),
            ("vaultCount", json!(-1)),
            ("activeVaultCount", json!(3)),
            ("syncErrors", json!(3)),
            ("pending", Value::Null),
            ("lastVerifiedSyncAt", json!("yesterday")),
        ] {
            let mut value = snapshot();
            value[key] = invalid;
            assert!(review(value, 500).is_err());
        }
    }
}
