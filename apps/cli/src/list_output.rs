//! Human-readable views of the existing list responses. Never render item bodies.
use std::io::IsTerminal as _;

#[path = "item_inventory.rs"]
mod item_inventory;

pub(crate) const ITEM_TYPES: [&str; 18] = [
    "login",
    "bank",
    "card",
    "wifi",
    "router",
    "ssh",
    "password",
    "note",
    "identity",
    "passport",
    "license",
    "membership",
    "database",
    "email",
    "medical",
    "api",
    "custom",
    "passkey",
];

use clap::{Args, ValueEnum};
use serde_json::Value;
use unicode_width::UnicodeWidthStr as _;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, ValueEnum)]
pub enum ListFormat {
    #[default]
    Json,
    Table,
}

#[derive(Debug, Args)]
pub struct ListOutputArgs {
    /// Output format. JSON remains the default, including when redirected.
    #[arg(long, value_enum, default_value = "json")]
    pub format: ListFormat,
    /// Table width in columns. Defaults to COLUMNS or detected terminal width; 100 when redirected.
    #[arg(long, value_parser = clap::value_parser!(u16).range(24..=240), requires = "format")]
    pub width: Option<u16>,
}

impl ListOutputArgs {
    fn columns(&self) -> usize {
        let terminal_width = || {
            std::env::var("COLUMNS")
                .ok()
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|width| (24..=240).contains(width))
                .or_else(|| {
                    terminal_size::terminal_size()
                        .map(|(terminal_size::Width(width), _)| width.clamp(24, 240))
                })
        };
        usize::from(
            self.width
                .or_else(|| {
                    std::io::stdout()
                        .is_terminal()
                        .then(terminal_width)
                        .flatten()
                })
                .unwrap_or(100),
        )
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.width.is_some() && self.format != ListFormat::Table {
            return Err("--width requires --format table".into());
        }
        Ok(())
    }
}

fn text<'a>(row: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    row[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
}

pub(crate) fn vaults(value: &Value, output: &ListOutputArgs) -> Result<String, String> {
    output.validate()?;
    if output.format == ListFormat::Json {
        return serde_json::to_string_pretty(value)
            .map_err(|_| "could not encode vault list".into());
    }
    let rows = value.as_array().ok_or("invalid vault list")?;
    if rows.is_empty() {
        return Ok("No vaults found.".into());
    }
    let rows = rows
        .iter()
        .map(|row| {
            vec![
                text(row, "name", "Private").to_owned(),
                text(row, "code", "-").to_owned(),
                if row["retired"] == true {
                    "Archived"
                } else {
                    "Active"
                }
                .into(),
            ]
        })
        .collect::<Vec<_>>();
    Ok(table(
        &["Name", "Code", "Status"],
        &rows,
        1,
        output.columns(),
    ))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum ItemSort {
    Title,
    Website,
}

#[derive(Debug, Default, Args, PartialEq, Eq)]
#[allow(clippy::struct_excessive_bools)] // Independent command-line switches.
pub struct ItemViewArgs {
    /// Print item selection codes and, with --all, vault codes only.
    #[arg(long, conflicts_with_all = ["summary", "count"])]
    codes_only: bool,
    /// Show aggregate cleanup counts only, without names, hosts or item codes.
    #[arg(long, conflicts_with_all = ["count", "limit", "offset", "sort"])]
    summary: bool,
    /// Print only the number of matches, without names or codes.
    #[arg(long, conflicts_with_all = ["limit", "offset", "sort"])]
    count: bool,
    /// Maximum number of entries to print after filtering and sorting.
    #[arg(long, value_parser = clap::value_parser!(u32).range(1..))]
    limit: Option<u32>,
    /// Skip this many matches before printing.
    #[arg(long)]
    offset: Option<u32>,
    /// Order by title or website host, ignoring case.
    #[arg(long, value_enum)]
    sort: Option<ItemSort>,
    /// Only include this exact website host, excluding subdomains.
    #[arg(long, conflicts_with = "missing_website")]
    host: Option<String>,
    /// Find logins without a saved website.
    #[arg(long)]
    missing_website: bool,
    /// Only include titles repeated within the filtered selection.
    #[arg(long)]
    repeated_titles: bool,
    /// Restrict search to the title.
    #[arg(long, requires = "search")]
    title_only: bool,
    /// Require every whitespace-separated search word, in any order.
    #[arg(long, requires = "search")]
    all_words: bool,
}

impl ItemViewArgs {
    pub(crate) fn validate(&self, search: Option<&str>, kind: Option<&str>) -> Result<(), String> {
        if search.is_some_and(|value| value.len() > 4096) {
            return Err("--search accepts at most 4096 bytes".into());
        }
        if self.missing_website && kind.is_some_and(|value| value != "login") {
            return Err("--missing-website applies only to logins".into());
        }
        if let Some(host) = &self.host
            && (host.len() > 253
                || host.contains(['/', '?', '#', '@', ':', '\\'])
                || host.trim() != host
                || website_host(host).is_none())
        {
            return Err("--host requires a hostname without scheme, port or path".into());
        }
        Ok(())
    }
}

fn website_host(value: &str) -> Option<String> {
    if value.len() > 4096 {
        return None;
    }
    let value = value.trim();
    if value.is_empty()
        || value.starts_with("//")
        || value.contains(['\\', '*'])
        || value.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let url = if value.contains("://") {
        url::Url::parse(value)
    } else {
        url::Url::parse(&format!("https://{value}"))
    }
    .ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.host_str().map(str::to_owned)
}

pub(crate) fn items(
    value: &Value,
    output: &ListOutputArgs,
    all: bool,
    search: Option<&str>,
    favorites: bool,
    item_type: Option<&str>,
    view: &ItemViewArgs,
) -> Result<String, String> {
    output.validate()?;
    // Preserve the exact legacy JSON response when no filters were requested.
    if output.format == ListFormat::Json
        && search.is_none()
        && !favorites
        && item_type.is_none()
        && *view == ItemViewArgs::default()
    {
        return serde_json::to_string_pretty(value)
            .map_err(|_| "could not encode item list".into());
    }
    let query = search.map(str::to_lowercase);
    let terms: Vec<&str> = match query.as_deref() {
        Some(value) if view.all_words => value.split_whitespace().collect(),
        Some(value) => vec![value],
        None => Vec::new(),
    };
    let host = view
        .host
        .as_deref()
        .map(|s| website_host(s).ok_or("invalid host"))
        .transpose()?;
    let mut rows = value
        .as_array()
        .ok_or("invalid item list")?
        .iter()
        .filter(|row| {
            let kind = text(row, "itemType", "login");
            let website = text(row, "website", "");
            if (favorites && row["favorite"] != true)
                || item_type.is_some_and(|target| target != kind)
                || (view.missing_website && (kind != "login" || !website.trim().is_empty()))
                || (host.is_some() && website_host(website) != host)
            {
                return false;
            }
            if terms.is_empty() {
                return true;
            }
            let title = text(row, "title", "").to_lowercase();
            let site = website.to_lowercase();
            terms
                .iter()
                .all(|term| title.contains(*term) || (!view.title_only && site.contains(*term)))
        })
        .collect::<Vec<_>>();
    let title_key = |row: &&Value| text(row, "title", "").trim().to_lowercase();
    if view.repeated_titles {
        let mut counts = std::collections::HashMap::new();
        for row in &rows {
            let title = title_key(row);
            if !title.is_empty() {
                *counts.entry(title).or_insert(0_usize) += 1;
            }
        }
        rows.retain(|row| counts.get(&title_key(row)).is_some_and(|n| *n > 1));
    }
    if view.summary {
        return item_inventory::render(&rows, output);
    }
    if view.count {
        return Ok(rows.len().to_string());
    }
    match view.sort {
        Some(ItemSort::Title) => rows.sort_by_cached_key(title_key),
        Some(ItemSort::Website) => rows.sort_by_cached_key(|row| {
            let host = website_host(text(row, "website", ""));
            (host.is_none(), host, title_key(row))
        }),
        None => {}
    }
    let start = (view.offset.unwrap_or(0) as usize).min(rows.len());
    let end = view.limit.map_or(rows.len(), |n| {
        start.saturating_add(n as usize).min(rows.len())
    });
    let rows = &rows[start..end];
    if view.codes_only {
        return item_inventory::codes(rows, all, output);
    }
    if output.format == ListFormat::Json {
        return serde_json::to_string_pretty(&rows)
            .map_err(|_| "could not encode item list".into());
    }
    Ok(item_table(rows, all, output.columns()))
}

fn item_table(rows: &[&Value], all: bool, columns: usize) -> String {
    if rows.is_empty() {
        return "No items found.".into();
    }
    let rows = rows
        .iter()
        .map(|row| {
            let mut cells = vec![
                text(row, "title", "Untitled").to_owned(),
                text(row, "website", "-").to_owned(),
                text(row, "code", "-").to_owned(),
                text(row, "itemType", "login").to_owned(),
            ];
            if all {
                cells.push(row["vaultId"].as_str().map_or_else(
                    || "-".into(),
                    |id| crate::client::Session::reference("V", id),
                ));
            }
            cells
        })
        .collect::<Vec<_>>();
    let headers = if all {
        &["Title", "Site", "Code", "Type", "Vault"][..]
    } else {
        &["Title", "Site", "Code", "Type"][..]
    };
    table(headers, &rows, 2, columns)
}

// Vault names, titles and sites are untrusted text. Suppress terminal commands,
// line injection and bidirectional overrides before measuring or displaying them.
fn safe_text(value: &str) -> String {
    value.chars().map(|c| match c {
        '\n' | '\r' | '\t' | '\u{2028}' | '\u{2029}' => ' ',
        c if c.is_control() || matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') => '?',
        c => c,
    }).collect()
}

fn fit(value: &str, width: usize) -> String {
    if value.width() <= width {
        return value.to_owned();
    }
    let mut clipped = String::new();
    for c in value.chars() {
        clipped.push(c);
        if clipped.width() > width.saturating_sub(1) {
            clipped.pop();
            break;
        }
    }
    clipped.push('…');
    clipped
}

fn table(headers: &[&str], rows: &[Vec<String>], code: usize, width: usize) -> String {
    let rows = rows
        .iter()
        .map(|row| row.iter().map(|s| safe_text(s)).collect::<Vec<_>>())
        .collect::<Vec<_>>();
    let mut widths = headers
        .iter()
        .enumerate()
        .map(|(i, header)| {
            rows.iter()
                .map(|row| row[i].width())
                .max()
                .unwrap_or(0)
                .max(header.width())
                .min(width)
        })
        .collect::<Vec<_>>();
    // Keep selection codes whole. At narrow widths, a labeled record layout is
    // clearer than squeezing five columns into unreadable fragments.
    let minimum = headers
        .iter()
        .enumerate()
        .map(|(i, h)| {
            if i == code || *h == "Vault" {
                widths[i]
            } else {
                h.width().max(8)
            }
        })
        .collect::<Vec<_>>();
    if minimum.iter().sum::<usize>() + 2 * (headers.len() - 1) > width {
        return rows
            .iter()
            .map(|row| {
                let mut lines = vec![row[code].clone()];
                for (i, header) in headers.iter().enumerate() {
                    if i != code {
                        let prefix = format!("  {header}: ");
                        lines.push(format!(
                            "{prefix}{}",
                            fit(&row[i], width.saturating_sub(prefix.width()))
                        ));
                    }
                }
                lines.join("\n")
            })
            .collect::<Vec<_>>()
            .join("\n\n");
    }
    while widths.iter().sum::<usize>() + 2 * (headers.len() - 1) > width {
        let Some(i) = (0..widths.len())
            .filter(|&i| widths[i] > minimum[i])
            .max_by_key(|&i| widths[i])
        else {
            break;
        };
        widths[i] -= 1;
    }
    let line = |cells: &[String]| {
        cells
            .iter()
            .enumerate()
            .map(|(i, cell)| {
                let cell = fit(cell, widths[i]);
                if i + 1 == cells.len() {
                    cell.clone()
                } else {
                    format!(
                        "{cell}{}",
                        " ".repeat(widths[i].saturating_sub(cell.width()))
                    )
                }
            })
            .collect::<Vec<_>>()
            .join("  ")
    };
    let mut lines = vec![line(
        &headers.iter().map(|h| (*h).to_owned()).collect::<Vec<_>>(),
    )];
    lines.push(
        widths
            .iter()
            .map(|&width| "-".repeat(width))
            .collect::<Vec<_>>()
            .join("  "),
    );
    lines.extend(rows.iter().map(|row| line(row)));
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Cli, run};
    use clap::Parser;
    use serde_json::json;

    fn items(
        value: &Value,
        output: &ListOutputArgs,
        all: bool,
        search: Option<&str>,
        favorites: bool,
        item_type: Option<&str>,
    ) -> Result<String, String> {
        super::items(
            value,
            output,
            all,
            search,
            favorites,
            item_type,
            &ItemViewArgs::default(),
        )
    }

    fn options(width: u16) -> ListOutputArgs {
        ListOutputArgs {
            format: ListFormat::Table,
            width: Some(width),
        }
    }

    pub(super) fn sample() -> Value {
        json!([
            {"title":"Atlas Mail", "website":"https://atlas.example", "code":"I-187AADBE55", "itemType":"login", "favorite":true, "vaultId":"3f55b208-1d78-4fd1-849c-7622f230c19c"},
            {"title":"Travel Wi-Fi", "website":"", "code":"I-008310DDDE", "itemType":"wifi", "favorite":false, "vaultId":"7bc57a18-f9ba-4dab-8e22-0cc390c5c125"},
            {"title":"Legacy", "website":"https://notes.example", "code":"I-AAAAAAAAAA"}
        ])
    }

    #[test]
    fn readable_preview_has_stable_columns_and_narrow_selection_codes() {
        let vault_data = json!([
            {"name":"Personal", "code":"V-91E900D1C9", "retired":false},
            {"name":"Work", "code":"V-95840506C7", "retired":false}
        ]);
        let rendered = vaults(&vault_data, &options(80)).unwrap();
        assert_eq!(
            rendered,
            "Name      Code          Status\n--------  ------------  ------\nPersonal  V-91E900D1C9  Active\nWork      V-95840506C7  Active"
        );
        let item_data = json!([
            {"title":"Atlas Mail", "website":"atlas.example", "code":"I-187AADBE55", "itemType":"login"},
            {"title":"Northstar Notes", "website":"notes.example", "code":"I-008310DDDE", "itemType":"note"}
        ]);
        let rendered_items = items(&item_data, &options(80), false, None, false, None).unwrap();
        let narrow = items(&item_data, &options(24), false, Some("atlas"), false, None).unwrap();
        assert_eq!(
            narrow,
            "I-187AADBE55\n  Title: Atlas Mail\n  Site: atlas.example\n  Type: login"
        );
        println!(
            "CLI_PREVIEW_BEGIN\n$ 127vaults vault list --format table\n{rendered}\n\n$ 127vaults item list --vault Personal --format table\n{rendered_items}\n\n$ 127vaults item list --search atlas --format table --width 24\n{narrow}\nCLI_PREVIEW_END"
        );
    }

    #[test]
    fn default_and_explicit_json_keep_exact_legacy_shape_and_order() {
        let value = sample();
        let options = ListOutputArgs {
            format: ListFormat::Json,
            width: None,
        };
        assert_eq!(
            items(&value, &options, true, None, false, None).unwrap(),
            serde_json::to_string_pretty(&value).unwrap()
        );
        assert_eq!(
            vaults(&value, &options).unwrap(),
            serde_json::to_string_pretty(&value).unwrap()
        );
        assert_eq!(
            items(&json!([]), &options, false, None, false, None).unwrap(),
            "[]"
        );
    }

    #[test]
    fn filters_compose_and_use_only_index_metadata() {
        let options = ListOutputArgs {
            format: ListFormat::Json,
            width: None,
        };
        let value = sample();
        let filtered = items(
            &value,
            &options,
            true,
            Some("ATLAS.EXAMPLE"),
            true,
            Some("login"),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&filtered).unwrap(),
            json!([value[0]])
        );
        let legacy = items(
            &value,
            &options,
            false,
            Some("legacy"),
            false,
            Some("login"),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&legacy).unwrap(),
            json!([value[2]])
        );
        assert_eq!(
            items(&value, &options, false, Some("Atlas"), true, Some("wifi")).unwrap(),
            "[]"
        );
        let injected = json!([{"title":"Visible", "password":"DO-NOT-DISPLAY", "username":"hidden-user", "customFields":[{"value":"HIDDEN-CUSTOM"}]}]);
        let table = items(
            &injected,
            &super::tests::options(100),
            false,
            None,
            false,
            None,
        )
        .unwrap();
        assert!(!table.contains("DO-NOT-DISPLAY"));
        assert!(!table.contains("hidden-user"));
        assert!(!table.contains("HIDDEN-CUSTOM"));
        assert_eq!(
            items(
                &injected,
                &options,
                false,
                Some("DO-NOT-DISPLAY"),
                false,
                None
            )
            .unwrap(),
            "[]"
        );
    }

    #[test]
    fn every_supported_width_preserves_item_and_vault_codes() {
        let value = sample();
        for width in 24..=240 {
            let table = items(&value, &options(width), true, None, false, None).unwrap();
            for code in [
                "I-187AADBE55",
                "I-008310DDDE",
                "I-AAAAAAAAAA",
                "V-91E900D1C9",
                "V-95840506C7",
            ] {
                assert!(
                    table.contains(code),
                    "missing {code} at width {width}: {table}"
                );
            }
            assert!(
                table.lines().all(|line| line.width() <= usize::from(width)),
                "too wide at {width}: {table}"
            );
        }
    }

    #[test]
    fn wide_and_combining_unicode_remains_valid_and_fits() {
        let value = json!([{"title":"日本語のパスワード🔑 e\u{301} 👩‍💻".repeat(10), "website":"https://例え.example", "code":"I-0123456789", "itemType":"login"}]);
        for width in 24..=100 {
            let result = items(&value, &options(width), false, None, false, None).unwrap();
            assert!(result.contains("I-0123456789"));
            assert!(
                result
                    .lines()
                    .all(|line| line.width() <= usize::from(width)),
                "{width}: {result}"
            );
            assert!(result.contains('…'));
        }
    }

    #[test]
    fn table_blocks_terminal_escape_line_and_bidi_injection() {
        let value = json!([{"name":"One\nTwo\r\t\u{1b}[31mRED\u{7}\u{9b}hidden\u{202e}reversed\u{2066}isolated\u{2028}next", "code":"V-0123456789", "retired":true}]);
        let result = vaults(&value, &options(240)).unwrap();
        assert_eq!(result.lines().count(), 3);
        assert!(!result.chars().any(|c| c.is_control() && c != '\n'));
        assert!(!result.contains('\u{202e}'));
        assert!(!result.contains('\u{2066}'));
        assert!(!result.contains('\u{2028}'));
        assert!(result.contains("Archived"));
        assert!(result.contains("V-0123456789"));
    }

    #[test]
    fn empty_results_and_archived_vaults_are_clear() {
        assert_eq!(
            vaults(&json!([]), &options(24)).unwrap(),
            "No vaults found."
        );
        assert_eq!(
            items(
                &sample(),
                &options(24),
                false,
                Some("no match"),
                false,
                None
            )
            .unwrap(),
            "No items found."
        );
        let result = vaults(&json!([{"name":"Archive", "code":"V-0123456789", "retired":true}, {"name":"Private", "code":"V-9876543210", "retired":false}]), &options(24)).unwrap();
        assert!(result.contains("Status: Archived"));
        assert!(result.contains("Status: Active"));
    }

    #[test]
    fn format_and_filter_flags_parse_and_invalid_width_fails_before_agent_access() {
        for command in [vec!["vault", "list"], vec!["item", "list", "--all"]] {
            let mut args = vec!["127vaults"];
            args.extend(command);
            args.extend(["--format", "table", "--width", "24"]);
            assert!(Cli::try_parse_from(args).is_ok());
        }
        assert!(
            Cli::try_parse_from([
                "127vaults",
                "item",
                "list",
                "--search",
                "mail",
                "--favorites",
                "--type",
                "login",
                "--format",
                "json"
            ])
            .is_ok()
        );
        for args in [
            vec!["127vaults", "item", "list", "--format", "yaml"],
            vec![
                "127vaults",
                "vault",
                "list",
                "--format",
                "table",
                "--width",
                "23",
            ],
            vec![
                "127vaults",
                "item",
                "list",
                "--format",
                "table",
                "--width",
                "241",
            ],
            vec!["127vaults", "item", "list", "--type", "invalid"],
            vec!["127vaults", "item", "list", "--width", "40"],
        ] {
            assert!(Cli::try_parse_from(args).is_err());
        }
        let cli = Cli::try_parse_from([
            "127vaults",
            "item",
            "list",
            "--format",
            "json",
            "--width",
            "40",
        ])
        .unwrap();
        assert_eq!(run(cli).unwrap_err(), "--width requires --format table");
    }
}

#[cfg(test)]
mod inventory_tests {
    use super::*;
    use crate::{Cli, Command, ItemCommand};
    use clap::Parser;
    use serde_json::json;

    fn inventory() -> Value {
        json!([
            {"title":"Calendar", "website":"https://accounts.example/schedule", "itemType":"login", "favorite":true},
            {"title":"CAlendar ", "website":"https://other.example/accounts.example", "itemType":"login"},
            {"title":"Example", "website":"accounts.example:8443", "itemType":"login"},
            {"title":"Missing", "website":"  "},
            {"title":"Note", "website":"", "itemType":"note"},
            {"title":"Shared", "website":"https://sub.accounts.example", "itemType":"login"},
            {"title":"Another", "website":"https://accounts.example.invalid", "itemType":"login"}
        ])
    }

    fn render(input: &Value, args: &[&str]) -> Result<String, String> {
        let cli = Cli::try_parse_from(
            ["127vaults", "item", "list"]
                .into_iter()
                .chain(args.iter().copied()),
        )
        .map_err(|error| error.to_string())?;
        let Command::Item {
            command:
                ItemCommand::List {
                    output,
                    view,
                    all,
                    search,
                    favorites,
                    item_type,
                    ..
                },
        } = cli.command
        else {
            unreachable!()
        };
        view.validate(search.as_deref(), item_type.as_deref())?;
        items(
            input,
            &output,
            all,
            search.as_deref(),
            favorites,
            item_type.as_deref(),
            &view,
        )
    }

    #[test]
    fn codes_only_can_be_filtered_and_paged_without_rendering_metadata() {
        let data = super::tests::sample();
        let text = render(&data, &["--codes-only", "--favorites", "--format", "table"]).unwrap();
        assert_eq!(text, "I-187AADBE55");
        let output = render(&data, &["--codes-only", "--offset", "1", "--limit", "1"]).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&output).unwrap(),
            json!([{"code":"I-008310DDDE"}])
        );
        for args in [["--codes-only", "--count"], ["--summary", "--codes-only"]] {
            assert!(render(&data, &args).is_err());
        }
    }

    #[test]
    fn summary_is_aggregate_and_respects_all_filters() {
        let input = inventory();
        let report = render(&input, &["--summary", "--favorites"]).unwrap();
        let parsed: Value = serde_json::from_str(&report).unwrap();
        assert_eq!(parsed["items"], 1);
        assert_eq!(parsed["byType"]["login"], 1);
        assert_eq!(parsed["repeatedTitleGroups"], 0);
        assert!(!report.contains("Calendar"));
        assert!(!report.contains("accounts.example"));
        let narrow = render(&input, &["--summary", "--format", "table", "--width", "24"]).unwrap();
        assert!(narrow.lines().all(|line| line.width() <= 24));
        assert!(narrow.contains("Favorites"));
        assert!(!narrow.contains("Missing\n"));
        assert!(render(&input, &["--summary", "--count"]).is_err());
        assert!(render(&input, &["--summary", "--limit", "5"]).is_err());
    }

    #[test]
    fn count_is_a_scalar_and_filters_apply_before_counting() {
        let input = inventory();
        assert_eq!(render(&input, &["--count"]).unwrap(), "7");
        assert_eq!(
            render(
                &input,
                &["--count", "--format", "table", "--repeated-titles"]
            )
            .unwrap(),
            "2"
        );
        assert_eq!(
            render(&input, &["--count", "--favorites", "--repeated-titles"]).unwrap(),
            "0"
        );
        assert_eq!(
            render(&input, &["--count", "--missing-website"]).unwrap(),
            "1"
        );
        assert_eq!(
            render(&input, &["--count", "--host", "ACCOUNTS.example"]).unwrap(),
            "2"
        );
        assert_eq!(
            render(
                &input,
                &["--count", "--host", "accounts.example", "--favorites"]
            )
            .unwrap(),
            "1"
        );
    }

    #[test]
    fn website_search_excludes_paths_and_sibling_domains() {
        let rows = inventory();
        let output = render(&rows, &["--host", "accounts.example", "--sort", "title"]).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&output).unwrap(),
            json!([rows[0], rows[2]])
        );
        for bad in [
            "",
            " ",
            "http://",
            "//example.org",
            "https://user@example.org",
            "file:///tmp/test",
            "https://*/",
        ] {
            assert_eq!(website_host(bad), None);
        }
    }

    #[test]
    fn words_match_across_fields_only_when_requested() {
        let input = inventory();
        assert_eq!(
            render(&input, &["--count", "--search", "schedule CALENDAR"]).unwrap(),
            "0"
        );
        assert_eq!(
            render(
                &input,
                &["--count", "--search", "schedule CALENDAR", "--all-words"]
            )
            .unwrap(),
            "1"
        );
        assert_eq!(
            render(&input, &["--count", "--search", "schedule", "--title-only"]).unwrap(),
            "0"
        );
        assert_eq!(
            render(&input, &["--count", "--search", "EXAMPLE", "--title-only"]).unwrap(),
            "1"
        );
    }

    #[test]
    fn stable_pagination_handles_ties_and_empty_pages() {
        let input = inventory();
        let page =
            |args: &[&str]| serde_json::from_str::<Value>(&render(&input, args).unwrap()).unwrap();
        assert_eq!(
            page(&["--sort", "title", "--offset", "1", "--limit", "2"]),
            json!([input[0], input[1]])
        );
        assert_eq!(
            page(&["--sort", "website", "--limit", "2"]),
            json!([input[0], input[2]])
        );
        assert_eq!(page(&["--offset", "4294967295"]), json!([]));
        assert_eq!(
            page(&["--offset", "6", "--limit", "4294967295"]),
            json!([input[6]])
        );
        assert_eq!(
            render(&input, &["--offset", "7", "--format", "table"]).unwrap(),
            "No items found."
        );
    }

    #[test]
    fn invalid_views_fail_before_opening_the_agent() {
        for args in [
            &["--count", "--limit", "1"][..],
            &["--count", "--offset", "1"],
            &["--count", "--sort", "website"],
            &["--limit", "0"],
            &["--offset", "-1"],
            &["--host", "example.org", "--missing-website"],
            &["--missing-website", "--type", "note"],
            &["--title-only"],
            &["--all-words"],
            &["--host", "https://example.org"],
            &["--host", "username@example.org"],
            &["--host", "*.example.org"],
            &["--host", "example.org/path"],
            &["--host", &"x".repeat(254)],
            &["--search", &"x".repeat(4097)],
        ] {
            assert!(render(&inventory(), args).is_err());
        }
    }
}
