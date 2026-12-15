use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use vaults_installer::Result;

pub fn parse_id(value: &str) -> std::result::Result<String, String> {
    let value = value.trim();
    if value.len() == 32 && value.bytes().all(|b| (b'a'..=b'p').contains(&b)) {
        Ok(value.to_owned())
    } else {
        Err("Copy the extension ID: exactly 32 lowercase letters a–p".into())
    }
}

fn parse_ids(value: &str) -> std::result::Result<Vec<String>, String> {
    value.split(',').map(parse_id).collect()
}

#[cfg(any(target_os = "macos", test))]
fn mac_desktop_hosts(app_directories: impl IntoIterator<Item = PathBuf>) -> Vec<PathBuf> {
    app_directories
        .into_iter()
        .map(|directory| {
            directory
                .join("127Vaults Desktop.app")
                .join("Contents")
                .join("MacOS")
                .join("127vaults-extension-host")
        })
        .filter(|host| host.is_file())
        .collect()
}

fn pasted_host_path(value: &str) -> Result<PathBuf> {
    let home = dirs::home_dir();
    let path = crate::journey::pasted_local_path_for(value, home.as_deref(), cfg!(windows))?;
    if !path.is_file() {
        return Err("Browser connector not found. Paste the executable inside Desktop or the CLI folder, not the extension folder".into());
    }
    Ok(path)
}

fn discover_host(candidates: &[PathBuf]) -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "127vaults-extension-host.exe"
    } else {
        "127vaults-extension-host"
    };
    let mut hosts = Vec::new();
    for directory in candidates {
        if let Ok(found) = crate::archive::find(directory, name) {
            hosts.push(found.join(name));
        }
    }
    #[cfg(windows)]
    {
        // Desktop's receipt points to its setup package; NSIS owns the actual path.
        let output = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command",
            "$p=(Get-Item 'HKCU:\\Software\\127Vaults\\127Vaults Desktop' -ErrorAction SilentlyContinue).GetValue(''); if($p){Write-Output (Join-Path $p '127vaults-extension-host.exe')}; Get-CimInstance Win32_Process -Filter \"Name='vaults-desktop-poc.exe'\" | ForEach-Object {if($_.ExecutablePath){Join-Path (Split-Path -Parent $_.ExecutablePath) '127vaults-extension-host.exe'}}"]).output().ok()?;
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            let path = PathBuf::from(line.trim());
            if path.is_file() && !hosts.contains(&path) {
                hosts.push(path);
            }
        }
    }
    #[cfg(not(windows))]
    for path in [
        "/usr/bin/127vaults-extension-host",
        "/usr/local/bin/127vaults-extension-host",
    ] {
        if Path::new(path).is_file() {
            hosts.push(PathBuf::from(path));
        }
    }
    #[cfg(target_os = "macos")]
    hosts.extend(mac_desktop_hosts(
        std::iter::once(PathBuf::from("/Applications")).chain(
            dirs::home_dir()
                .filter(|path| path.is_absolute())
                .map(|home| home.join("Applications")),
        ),
    ));
    // A stale CLI receipt must not downgrade a freshly installed Desktop connector.
    newest_host(hosts, connector_version)
}

fn newest_host(
    hosts: Vec<PathBuf>,
    version: impl Fn(&Path) -> Option<[u32; 3]>,
) -> Option<PathBuf> {
    hosts
        .into_iter()
        .max_by_key(|host| version(host).unwrap_or([0, 0, 0]))
}

fn connector_version(host: &Path) -> Option<[u32; 3]> {
    let cli = host.parent()?.join(if cfg!(windows) {
        "127vaults.exe"
    } else {
        "127vaults"
    });
    let output = Command::new(cli).arg("--version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let version = text.trim().strip_prefix("127vaults ")?;
    parse_version(version)
}

fn parse_version(version: &str) -> Option<[u32; 3]> {
    let values: Vec<u32> = version
        .split('.')
        .map(str::parse)
        .collect::<std::result::Result<_, _>>()
        .ok()?;
    values.try_into().ok()
}

fn windows_registration_script() -> String {
    let mut script = format!(
        "param([string]$IdsCsv,[string]$HostPath)\n& {{\n{}\n}} -ExtensionIds ($IdsCsv.Split(',')) -HostBinary $HostPath -Browser Both\nif(!$?){{throw 'Connector registration failed'}}\nforeach($browser in @('Microsoft\\Edge','Google\\Chrome')){{\n$key='HKCU:\\Software\\'+$browser+'\\NativeMessagingHosts\\com.127vaults.connector'\n$p=(Get-Item -LiteralPath $key -ErrorAction Stop).GetValue('')\n$m=Get-Content -LiteralPath $p -Raw | ConvertFrom-Json\nif($m.path -ne $HostPath){{throw 'Connector registration path mismatch'}}\nforeach($id in $IdsCsv.Split(',')){{if($m.allowed_origins -notcontains ('chrome-extension://'+$id+'/')){{throw 'Extension ID registration mismatch'}}}}\n}}\n",
        include_str!("../../extension/install-native-host.ps1")
    );
    let remember = r"$previousHosts=@();foreach($browser in @('Microsoft\Edge','Google\Chrome')){try{$p=(Get-Item ('HKCU:\Software\'+$browser+'\NativeMessagingHosts\com.127vaults.connector') -ErrorAction Stop).GetValue('');$previousHosts+=((Get-Content -LiteralPath $p -Raw|ConvertFrom-Json).path)}catch{}}";
    script = script.replacen("\n& {\n", &format!("\n{remember}\n& {{\n"), 1);
    // Existing native ports otherwise keep using the previously registered binary.
    script.push_str(r#"Get-CimInstance Win32_Process -Filter "Name='127vaults-extension-host.exe'" | Where-Object {$_.ExecutablePath -and $_.ExecutablePath -ne $HostPath -and $previousHosts -contains $_.ExecutablePath} | ForEach-Object {Stop-Process -Id $_.ProcessId -ErrorAction Stop}
"#);
    script
}

fn ps_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn register_windows_outside_caller(
    script: &Path,
    ids: &[String],
    host: &Path,
    root: &Path,
) -> Result<()> {
    let result = root.join(format!("connector-result-{}.json", uuid::Uuid::new_v4()));
    let result_literal = ps_literal(&result.to_string_lossy());
    let work = format!(
        r#"$ErrorActionPreference='Stop'
try {{
& {} -IdsCsv {} -HostPath {}
if(!$?){{throw 'Connector registration failed'}}
$resultJson='{{"ok":true}}'
}} catch {{
$resultJson=(@{{ok=$false;error=$_.Exception.Message}} | ConvertTo-Json)
}}
$resultPath={}
[IO.File]::WriteAllText(($resultPath+'.tmp'), $resultJson)
[IO.File]::Move(($resultPath+'.tmp'), $resultPath)"#,
        ps_literal(&script.to_string_lossy()),
        ps_literal(&ids.join(",")),
        ps_literal(&host.to_string_lossy()),
        result_literal
    );
    // WMI starts the registration outside a packaged caller's inherited registry view.
    let launch = format!(
        r"$ErrorActionPreference='Stop'
$encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes({}))
$r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{{CommandLine=('powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand '+$encoded)}}
if($r.ReturnValue -ne 0){{throw 'Cannot start Windows connector registration'}}
$deadline=[DateTime]::UtcNow.AddSeconds(30)
while(!(Test-Path -LiteralPath {})){{if([DateTime]::UtcNow -gt $deadline){{throw 'Connector registration timed out'}};Start-Sleep -Milliseconds 100}}
",
        ps_literal(&work),
        result_literal
    );
    let status = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(launch)
        .status()?;
    if !status.success() {
        return Err("Windows connector setup failed; rerun from a normal Windows terminal".into());
    }
    let value: serde_json::Value = serde_json::from_slice(&fs::read(&result)?)?;
    fs::remove_file(result)?;
    if value["ok"] != true {
        return Err(format!(
            "Connector registration failed: {}",
            value["error"].as_str().unwrap_or("unknown error")
        )
        .into());
    }
    Ok(())
}

fn verify_connector(directory: &Path, host: &Path) -> Result<()> {
    if !host.is_file() {
        return Err("Native connector executable does not exist".into());
    }
    let mut probe = Command::new(host);
    probe.arg("--namespace");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        probe.creation_flags(0x0800_0000);
    }
    let identity = probe.output()?;
    let identity: serde_json::Value = if identity.status.success() {
        serde_json::from_slice(&identity.stdout)?
    } else {
        return Err(
            "Update the connector first; its installation namespace could not be verified".into(),
        );
    };
    if identity["namespace"] != crate::namespace::Namespace::current()?.id() {
        return Err(
            "Connector and installer namespaces differ; no browser registration was changed".into(),
        );
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(directory.join("manifest.json"))?)?;
    let version = connector_version(host);
    if let Some(required) = manifest["version"].as_str().and_then(parse_version) {
        let actual = version.ok_or(
            "Could not verify the browser connector version. Use the executable inside Desktop or beside the 127vaults CLI; do not copy it on its own",
        )?;
        if actual < required {
            return Err(format!(
                "The extension requires connector {}.{}.{} or newer; found {}.{}.{}. Update Desktop or CLI first",
                required[0], required[1], required[2], actual[0], actual[1], actual[2]
            ).into());
        }
    }
    cliclack::log::info(format!(
        "Browser connector: {} (version {})",
        host.display(),
        version.map_or_else(
            || "unknown".into(),
            |v| format!("{}.{}.{}", v[0], v[1], v[2])
        )
    ))?;
    Ok(())
}

pub fn setup(
    root: &Path,
    directory: &Path,
    supplied_ids: &[String],
    supplied_host: Option<&Path>,
    candidates: &[PathBuf],
    interactive: bool,
) -> Result<()> {
    cliclack::note(
        "Connect your browser extension",
        format!(
            "Open edge://extensions or chrome://extensions. Enable Developer mode, choose Load unpacked, and select {}. Copy the ID shown under 127Vaults. For both browsers, provide both IDs separated by commas.",
            directory.display()
        ),
    )?;
    let ids = if supplied_ids.is_empty() {
        if !interactive {
            return Err("Extension files are installed, but connector setup is unfinished. Rerun interactively or provide --extension-ids ID (and --extension-host PATH if needed)".into());
        }
        crate::journey::input_with_retry(|| {
            let input: String = cliclack::input("Extension ID shown in your browser")
                .required(false)
                .interact()?;
            Ok(parse_ids(&input).map_err(|error| format!("{error} Copy the ID under 127Vaults in chrome://extensions or edge://extensions.").into()))
        })?
    } else {
        supplied_ids
            .iter()
            .map(|id| parse_id(id))
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    let host = supplied_host
        .map(Path::to_owned)
        .or_else(|| discover_host(candidates));
    let host = match host {
        Some(path) => path,
        None if interactive => {
            crate::journey::input_with_retry(|| {
                let value: String =
                    cliclack::input("Path to the 127Vaults browser connector executable")
                        .required(false)
                        .interact()?;
                Ok(pasted_host_path(&value).map_err(|error| format!("{error} Use the connector executable from your Desktop or CLI installation.").into()))
            })?
        }
        None => {
            return Err(
                "Install Desktop or CLI, or provide --extension-host PATH to its native connector"
                    .into(),
            );
        }
    };
    verify_connector(directory, &host).map_err(crate::recovery(
        "Checking extension connector compatibility",
        "Update Desktop or CLI and rerun with its native connector executable.",
    ))?;
    let host = fs::canonicalize(host)?;
    #[cfg(windows)]
    let host = PathBuf::from(
        host.to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&host.to_string_lossy()),
    );
    let register = || -> Result<()> {
        if cfg!(windows) {
            let script = root.join("setup-extension-connector.ps1");
            fs::write(&script, windows_registration_script())?;
            register_windows_outside_caller(&script, &ids, &host, root)?;
        } else {
            let script = root.join("setup-extension-connector.sh");
            fs::write(
                &script,
                include_str!("../../extension/install-native-host.sh"),
            )?;
            crate::prerequisites::run(Command::new("bash").arg(script).arg(&host).args(&ids))?;
        }
        Ok(())
    };
    register().map_err(crate::recovery(
        "Registering the browser connector",
        "Check write access for the current browser profile and that managed-browser policy permits native messaging. Rerun under the same account as the browser.",
    ))?;
    cliclack::log::success("Extension IDs registered with the local connector")?;
    if interactive && !cliclack::confirm("Unlock Desktop or CLI, reopen the browser popup, and check that it detects your client. Is it connected?").interact()? {
        return Err("Extension setup is unfinished. Correct the connection and rerun the installer; installed files are preserved".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_mac_connector_only_inside_the_installed_app() {
        let fixture = std::env::temp_dir().join(format!("vaults-desktop-{}", uuid::Uuid::new_v4()));
        let system = fixture.join("Applications");
        let home = fixture.join("user/Applications");
        let host = home.join("127Vaults Desktop.app/Contents/MacOS/127vaults-extension-host");
        fs::create_dir_all(host.parent().unwrap()).unwrap();
        fs::create_dir_all(&system).unwrap();
        fs::write(
            system.join("127vaults-extension-host"),
            b"not inside an app",
        )
        .unwrap();
        fs::write(&host, b"fixture").unwrap();
        assert_eq!(mac_desktop_hosts([system, home]), vec![host.clone()]);
        assert_eq!(
            pasted_host_path(&format!("\"{}\"", host.display())).unwrap(),
            host
        );
        #[cfg(not(windows))]
        assert_eq!(
            pasted_host_path(&host.to_string_lossy().replace(' ', "\\ ")).unwrap(),
            host
        );
        assert!(pasted_host_path(host.parent().unwrap().to_str().unwrap()).is_err());
        fs::remove_dir_all(fixture).unwrap();
    }

    #[test]
    fn newer_desktop_connector_wins_over_first_old_cli_candidate() {
        let cli = PathBuf::from("old-cli");
        let desktop = PathBuf::from("new-desktop");
        let chosen = newest_host(vec![cli, desktop.clone()], |p| {
            Some(if p == Path::new("old-cli") {
                [0, 1, 5]
            } else {
                [0, 1, 7]
            })
        });
        assert_eq!(chosen, Some(desktop));
    }
    #[cfg(windows)]
    #[test]
    fn windows_registration_launcher_handles_paths_and_reports_failure() {
        let directory =
            std::env::temp_dir().join(format!("vaults setup's {}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let script = directory.join("fixture.ps1");
        let marker = directory.join("marker.txt");
        fs::write(
            &script,
            "param([string]$IdsCsv,[string]$HostPath)\n[IO.File]::WriteAllText($HostPath,$IdsCsv)",
        )
        .unwrap();
        let ids = vec!["eopolmaibhpjknmjddngfkkebejnmboo".to_owned()];
        let success = register_windows_outside_caller(&script, &ids, &marker, &directory);
        let received = fs::read_to_string(&marker);
        fs::write(&script, "throw 'deliberate fixture failure'").unwrap();
        let failure = register_windows_outside_caller(&script, &ids, &marker, &directory);
        fs::remove_dir_all(directory).unwrap();
        assert!(success.is_ok(), "{success:?}");
        assert_eq!(received.unwrap(), ids[0]);
        assert!(
            failure
                .unwrap_err()
                .to_string()
                .contains("deliberate fixture failure")
        );
    }

    #[cfg(windows)]
    #[test]
    fn registers_and_verifies_ids_in_isolated_registry_keys() {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let directory = std::env::temp_dir().join(format!("vaults-extension-test-{id}"));
        fs::create_dir(&directory).unwrap();
        let host = directory.join("127vaults-extension-host.exe");
        let fixture = directory.join("host.rs");
        fs::write(
            &fixture,
            r#"fn main() {
            assert_eq!(std::env::args().nth(1).as_deref(), Some("--namespace"));
            println!("{{\"nativeHost\":\"com.127vaults.connector\"}}");
        }"#,
        )
        .unwrap();
        assert!(
            Command::new("rustc")
                .arg(&fixture)
                .arg("-o")
                .arg(&host)
                .status()
                .unwrap()
                .success()
        );
        let key = format!(r"HKCU:\Software\127Vaults\InstallerTests\{id}");
        let script = directory.join("register.ps1");
        // Run the real registration/verification logic without touching browser keys.
        fs::write(
            &script,
            windows_registration_script().replace(r"HKCU:\Software\", &format!("{key}\\")),
        )
        .unwrap();
        let status = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(&script)
            .arg("-IdsCsv")
            .arg("eopolmaibhpjknmjddngfkkebejnmboo,pbikmbchaligkhgjodbeomhfmkpooald")
            .arg("-HostPath")
            .arg(&host)
            .status()
            .unwrap();
        let manifest = fs::read(directory.join("com.127vaults.connector.json"));
        let cleanup = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("Remove-Item -LiteralPath '{key}' -Recurse -Force"))
            .status()
            .unwrap();
        fs::remove_dir_all(directory).unwrap();
        assert!(status.success());
        assert!(cleanup.success());
        let manifest: serde_json::Value = serde_json::from_slice(&manifest.unwrap()).unwrap();
        assert_eq!(manifest["allowed_origins"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn validates_browser_ids_without_accepting_urls_or_script_arguments() {
        assert_eq!(
            parse_ids(" eopolmaibhpjknmjddngfkkebejnmboo,pbikmbchaligkhgjodbeomhfmkpooald ")
                .unwrap()
                .len(),
            2
        );
        for input in [
            "",
            "abc",
            "Eopolmaibhpjknmjddngfkkebejnmboo",
            "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
            "chrome-extension://eopolmaibhpjknmjddngfkkebejnmboo/",
            "a; whoami",
            "eopolmaibhpjknmjddngfkkebejnmboo,",
        ] {
            assert!(parse_ids(input).is_err(), "{input}");
        }
    }
}
