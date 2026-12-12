# Chrome / Edge private test extension

Extract this ZIP and keep the `127vaults-extension` directory at a stable path.
Open `chrome://extensions` or `edge://extensions`, enable Developer mode, choose
Load unpacked, and select that directory. This is a Chromium Manifest V3 build;
Firefox and a browser-store installation are not included.

When Browser extension is selected in the combined installer, setup pauses after
extracting the files. Load that folder in your browser, then paste the ID shown
under 127Vaults into the installer. Supply both IDs separated by commas if you use
Chrome and Edge. Setup finds the installed Desktop or CLI connector, registers
the IDs, and asks you to verify that the popup detects your unlocked client.
If setup cannot finish, it keeps the files and resumes when you rerun it.

On macOS, the installer also looks for Desktop in Applications and in your
user's Applications folder. If prompted for the connector, paste the path to
the executable inside the installed app, for example
/Applications/127Vaults Desktop.app/Contents/MacOS/127vaults-extension-host.
Plain, quoted, and Terminal-escaped paths are accepted. Keep the connector
inside the app or beside the CLI so that setup can verify its version. Do not
select the unpacked extension directory or copy the executable out by itself.

For unattended setup, pass `--extension-ids ID` (comma-separated for multiple
browsers) and optionally `--extension-host PATH` for an existing connector.
`--yes` does not skip the ID requirement. On Windows, registration runs through a separate Windows management process so
browsers can see it even when setup was launched by a packaged development tool.

For the web source, keep your enrolled web vault open and unlocked and configure
its HTTPS address in the popup. For desktop or CLI sources, install the matching
client package and register its bundled `127vaults-extension-host` executable
using the client package's script and the extension ID shown by your browser.
Use the Windows PowerShell script or Linux shell script in that client package.

Test with a sample login on an HTTPS site you control. Unlock the source,
open the popup, choose the matching login and request fill. The form is not
submitted automatically. The passkey provider is opt-in and experimental.
Matching logins appear on any HTTPS page of the saved site's exact host and port,
even without a login form. A saved bare domain such as `vercel.com` is interpreted
as HTTPS for matching only; its stored value is unchanged. Paths do not restrict
matching. Subdomains, different ports, HTTP pages and lookalike domains do not
match automatically. This applies to Desktop, CLI and unlocked web sources,
including related logins.
There is no store signature or automatic update; compare package checksums with
the sender and reload the extension after replacing its files.
