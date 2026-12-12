import { Button } from "@127vaults/ui";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { diagnosticReport } from "../../../../packages/domain/src/connection-help.mjs";

const states = {
  unconfigured: ["No server selected", "Import a server connection file from your administrator."],
  unreachable: ["Unreachable", "Check that the server is running and this device is on its network."],
  "certificate-not-trusted": ["Certificate not trusted", "Ask your administrator to verify the certificate and send the matching connection file."],
  "wrong-installation": ["Wrong installation", "Ask your administrator to confirm the address for this server profile."],
  "sign-in-needed": ["Sign-in needed", "Sign in online to verify your session."],
  connected: ["Connected", "You can sync this vault from Profile settings."],
  unverified: ["Couldn’t verify the connection", "Ask your administrator to check the server using the redacted details."],
} as const;

type Result = keyof typeof states;
const reportCategories: Partial<Record<Result, string>> = {
  unreachable: "network",
  "certificate-not-trusted": "certificate",
  "wrong-installation": "identity",
  "sign-in-needed": "authentication",
};

type ConnectionCheck = { result: Result; lastSuccessful: number | null; readOnly: boolean | null };
type Props = { address?: string | null; enrolled: boolean; unlocked: boolean; onSignIn: () => void };

function displayAddress(raw?: string | null) {
  if (!raw) return "No server selected";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "Unavailable";
    return url.origin + (/^\/t\/[a-z0-9-]{1,63}\/?$/.test(url.pathname) ? url.pathname.replace(/\/$/, "") : "");
  } catch {
    return "Unavailable";
  }
}

export function ServerConnectionPanel({ address, enrolled, unlocked, onSignIn }: Props) {
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<ConnectionCheck | null>(null);
  const [checking, setChecking] = useState(true);
  const [copyStatus, setCopyStatus] = useState("");
  const [manualCopy, setManualCopy] = useState("");

  useEffect(() => {
    let active = true;
    setChecking(true);
    void invoke<ConnectionCheck>("check_server_connection").then(result => {
      if (active) setCheck(result);
    }).catch(() => {
      if (active) setCheck(previous => ({ result: "unverified", lastSuccessful: previous?.lastSuccessful ?? null, readOnly: null }));
    }).finally(() => {
      if (active) setChecking(false);
    });
    return () => { active = false; };
  }, [attempt]);

  const result = check?.result ?? (address ? null : "unconfigured");
  const copy = async () => {
    const report = diagnosticReport("desktop", {
      trustConfigured: Boolean(address),
      deviceEnrolled: enrolled,
      unlocked,
    });
    const details = JSON.stringify({
      ...report,
      category: (result && reportCategories[result]) || report.category,
      connectionResult: result ?? "not-checked",
      ...(result === "connected" && check?.readOnly === true ? { licenseReadOnly: true } : {}),
    }, null, 2);
    try {
      await navigator.clipboard.writeText(details);
      setCopyStatus("Redacted details copied.");
      setManualCopy("");
    } catch {
      setCopyStatus("Select the redacted details below to copy them.");
      setManualCopy(details);
    }
  };

  return <section aria-label="Server Connection" className="grid gap-3 rounded-xl border border-white/10 p-4 text-sm text-slate-200">
    <h4 className="font-semibold">Server Connection</h4>
    <dl className="grid gap-2">
      <div>
        <dt className="text-xs text-slate-400">Server address</dt>
        <dd className="break-all">{displayAddress(address)}</dd>
      </div>
      <div>
        <dt className="text-xs text-slate-400">Last successful connection</dt>
        <dd>{check?.lastSuccessful ? new Date(check.lastSuccessful).toLocaleString() : "No successful check recorded"}</dd>
      </div>
    </dl>
    <div role="status" aria-live="polite">
      <p className="font-medium">{checking ? "Checking server…" : result ? states[result][0] : "Ready to check"}</p>
      {!checking && result && <p className="mt-1 text-xs text-slate-400">{result === "connected" && check?.readOnly ? "Ask your administrator to renew the server license." : states[result][1]}</p>}
      {!checking && result === "connected" && check?.readOnly && <p className="mt-2 text-amber-200">License read-only. Reads and exports are available.</p>}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={checking} onClick={() => {
        setCopyStatus("");
        setManualCopy("");
        setAttempt(value => value + 1);
      }}>Check again</Button>
      {!checking && result === "sign-in-needed" && <Button type="button" variant="secondary" onClick={onSignIn}>Go to sign-in</Button>}
      <Button type="button" variant="ghost" onClick={() => void copy()}>Copy redacted details</Button>
    </div>
    {copyStatus && <p role="status" className="text-xs text-slate-400">{copyStatus}</p>}
    {manualCopy && <textarea aria-label="Redacted connection details" className="w-full rounded-lg border border-white/15 bg-slate-950 p-2 font-mono text-xs" rows={6} readOnly value={manualCopy} onFocus={event => event.currentTarget.select()} />}
  </section>;
}
