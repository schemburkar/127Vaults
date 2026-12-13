//! Aggregate only the fields already present in the local index. The output
//! vocabulary is fixed so an unexpected item type cannot leak arbitrary text.
use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use serde_json::Value;

use super::{ITEM_TYPES, ListFormat, ListOutputArgs, table, text, website_host};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Inventory {
    items: usize,
    favorites: usize,
    logins_with_host: usize,
    missing_website: usize,
    unrecognized_website: usize,
    distinct_login_hosts: usize,
    multi_login_hosts: usize,
    repeated_title_groups: usize,
    items_with_repeated_titles: usize,
    by_type: BTreeMap<&'static str, usize>,
}

fn summarize(rows: &[&Value]) -> Inventory {
    let mut result = Inventory {
        items: rows.len(),
        ..Inventory::default()
    };
    let mut titles = HashMap::new();
    let mut hosts = HashMap::new();
    for row in rows {
        result.favorites += usize::from(row["favorite"] == true);
        let title = text(row, "title", "").trim();
        if !title.is_empty() {
            *titles.entry(title.to_lowercase()).or_insert(0_usize) += 1;
        }
        let kind = text(row, "itemType", "login");
        let label = ITEM_TYPES
            .into_iter()
            .find(|candidate| *candidate == kind)
            .unwrap_or("other");
        *result.by_type.entry(label).or_default() += 1;
        if kind != "login" {
            continue;
        }
        let site = text(row, "website", "");
        if site.trim().is_empty() {
            result.missing_website += 1;
        } else if let Some(host) = website_host(site) {
            result.logins_with_host += 1;
            *hosts.entry(host).or_insert(0_usize) += 1;
        } else {
            result.unrecognized_website += 1;
        }
    }
    result.distinct_login_hosts = hosts.len();
    result.multi_login_hosts = hosts.values().filter(|count| **count > 1).count();
    for count in titles.into_values().filter(|count| *count > 1) {
        result.repeated_title_groups += 1;
        result.items_with_repeated_titles += count;
    }
    result
}

pub(super) fn render(rows: &[&Value], output: &ListOutputArgs) -> Result<String, String> {
    let report = summarize(rows);
    if output.format == ListFormat::Json {
        return serde_json::to_string_pretty(&report)
            .map_err(|_| "could not encode item summary".to_owned());
    }
    let mut metrics: Vec<Vec<String>> = [
        ("Items", report.items),
        ("Favorites", report.favorites),
        ("Logins with host", report.logins_with_host),
        ("Missing website", report.missing_website),
        ("Invalid website", report.unrecognized_website),
        ("Login hosts", report.distinct_login_hosts),
        ("Shared hosts", report.multi_login_hosts),
        ("Repeated titles", report.repeated_title_groups),
        ("Items in groups", report.items_with_repeated_titles),
    ]
    .into_iter()
    .map(|(label, value)| vec![label.to_owned(), value.to_string()])
    .collect();
    metrics.extend(
        report
            .by_type
            .into_iter()
            .map(|(kind, count)| vec![format!("Type: {kind}"), count.to_string()]),
    );
    Ok(table(
        &["Index summary", "Count"],
        &metrics,
        1,
        output.columns(),
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SelectionCode<'a> {
    code: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    vault_code: Option<String>,
}

fn selection_code(row: &Value, all: bool) -> Result<SelectionCode<'_>, String> {
    let code = text(row, "code", "");
    if !code.strip_prefix("I-").is_some_and(|suffix| {
        suffix.len() == 10
            && suffix
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'A'..=b'F').contains(&b))
    }) {
        return Err("item selection code unavailable".into());
    }
    let vault_code = if all {
        let vault = text(row, "vaultId", "");
        uuid::Uuid::parse_str(vault).map_err(|_| "vault selection code unavailable")?;
        Some(crate::client::Session::reference("V", vault))
    } else {
        None
    };
    Ok(SelectionCode { code, vault_code })
}

pub(super) fn codes(rows: &[&Value], all: bool, output: &ListOutputArgs) -> Result<String, String> {
    let values = rows
        .iter()
        .map(|row| selection_code(row, all))
        .collect::<Result<Vec<_>, _>>()?;
    if output.format == ListFormat::Json {
        return serde_json::to_string_pretty(&values)
            .map_err(|_| "could not encode item codes".to_owned());
    }
    if values.is_empty() {
        return Ok("No items found.".into());
    }
    let separator = if output.columns() < 26 { "\n  " } else { "  " };
    Ok(values
        .into_iter()
        .map(|row| match row.vault_code {
            Some(vault) => format!("{vault}{separator}{}", row.code),
            None => row.code.to_owned(),
        })
        .collect::<Vec<_>>()
        .join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn summarizes_legacy_and_unrecognized_data_without_echoing_any_dynamic_labels() {
        let rows = [
            json!({"title":"Private Fixture","website":"https://example.invalid/path","favorite":true}),
            json!({"title":"private fixture ","website":"EXAMPLE.INVALID:444","itemType":"login"}),
            json!({"title":"Other record","website":"  ","itemType":"login"}),
            json!({"title":"Broken address","website":"file:///private","itemType":"login"}),
            json!({"itemType":"note","title":"Private Fixture"}),
            json!({"itemType":"private text\ncontrol","code":"private-code","vaultId":"private-id"}),
        ];
        let input = rows.iter().collect::<Vec<_>>();
        let report = summarize(&input);
        assert_eq!(report.items, 6);
        assert_eq!(report.logins_with_host, 2);
        assert_eq!(report.distinct_login_hosts, 1);
        assert_eq!(report.multi_login_hosts, 1);
        assert_eq!(report.favorites, 1);
        assert_eq!(report.missing_website, 1);
        assert_eq!(report.unrecognized_website, 1);
        assert_eq!(report.repeated_title_groups, 1);
        assert_eq!(report.items_with_repeated_titles, 3);
        assert_eq!(report.by_type.get("login"), Some(&4));
        assert_eq!(report.by_type.get("other"), Some(&1));
        for format in [ListFormat::Json, ListFormat::Table] {
            let output = render(
                &input,
                &ListOutputArgs {
                    format,
                    width: None,
                },
            )
            .unwrap();
            for omitted in [
                "private",
                "example.invalid",
                "other record",
                "broken address",
                "control",
            ] {
                assert!(!output.to_lowercase().contains(omitted));
            }
        }
    }

    #[test]
    fn code_views_reject_untrusted_labels_and_keep_both_codes_complete() {
        for code in [
            "I-1234567890\n",
            "I-1122334455a",
            "I-abcdefghij",
            "I-DEADBEEF1Z",
            "V-1234567890",
        ] {
            let row = json!({"code": code});
            assert!(selection_code(&row, false).is_err());
        }
        let row = json!({"code":"I-1122334455", "title":"secret title", "vaultId":"not a UUID"});
        assert!(selection_code(&row, true).is_err());
        let mut valid = row;
        valid["vaultId"] = json!(uuid::Uuid::new_v4().to_string());
        let narrow = codes(
            &[&valid],
            true,
            &ListOutputArgs {
                format: ListFormat::Table,
                width: Some(24),
            },
        )
        .unwrap();
        assert!(narrow.starts_with("V-"));
        assert!(narrow.ends_with("\n  I-1122334455"));
        assert_eq!(narrow.lines().next().unwrap().len(), 12);
        let json = codes(
            &[&valid],
            true,
            &ListOutputArgs {
                format: ListFormat::Json,
                width: None,
            },
        )
        .unwrap();
        assert!(!json.contains("secret title"));
        assert!(!json.contains("vaultId"));
        assert!(json.contains("vaultCode"));
    }

    #[test]
    fn empty_summary_has_no_phantom_items() {
        let report = summarize(&[]);
        assert_eq!(report.items, 0);
        assert_eq!(report.repeated_title_groups, 0);
        assert!(report.by_type.is_empty());
    }
}
