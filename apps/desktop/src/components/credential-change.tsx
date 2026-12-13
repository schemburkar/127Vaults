import { useState } from "react";
import { Button, Input } from "@127vaults/ui";

type Action = "password" | "account-secret" | "resume" | "abort";
export type CredentialChange = { action: Action; accountSecret: string; masterPassword: string; replacement: string };

export function CredentialChangeForm({ recovery, submit }: { recovery?: boolean; submit: (value: CredentialChange) => Promise<void> }) {
  const [action, setAction] = useState<Action>(recovery ? "resume" : "password");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const replacing = action === "password" || action === "account-secret";
  return <details className="rounded-xl border border-white/10 p-4">
    <summary className="cursor-pointer font-semibold">{recovery ? "Resolve pending credential change" : "Change Vault credentials"}</summary>
    <form className="mt-3 grid gap-3" onSubmit={async event => {
      event.preventDefault();
      if (working) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      const replacement = String(data.get("replacement") ?? "");
      if (replacement !== String(data.get("confirm") ?? "")) {
        setError("The replacement values do not match.");
        return;
      }
      const value = { action, accountSecret: String(data.get("secret")), masterPassword: String(data.get("password")), replacement };
      form.reset();
      setWorking(true);
      setError("");
      try { await submit(value); }
      catch { setError("Could not start the credential operation. Try again."); }
      finally { setWorking(false); }
    }}>
      <label className="grid gap-1">Action
        <select className="desktop-settings-select" value={action} disabled={working} onChange={event => { const next = event.target.value as Action; event.currentTarget.form?.reset(); setAction(next); setError(""); }}>
          {recovery ? <><option value="resume">Verify new credentials and finish</option><option value="abort">Verify old credentials and cancel</option></> :
            <><option value="password">Change master password</option><option value="account-secret">Rotate account secret</option></>}
        </select>
      </label>
      <p>{action === "account-secret" ? "Sync all devices first. Save the new account secret in your recovery materials. Other devices must enroll again."
        : action === "password" ? "Sync all devices first. All devices will need to sign in again."
        : action === "resume" ? "Enter the new credential pair to confirm the change with the server."
        : "Enter the old credential pair. Cancellation requires online verification."}</p>
      <label className="grid gap-1">Account secret<Input name="secret" type="password" autoComplete="off" required pattern="[0-9A-Fa-f]{64}" maxLength={64} /></label>
      <label className="grid gap-1">Master password<Input name="password" type="password" autoComplete="current-password" required maxLength={1024} /></label>
      {replacing && <div className="grid gap-3" key={action}>
        <label className="grid gap-1">{action === "password" ? "New master password" : "New account secret (64 hexadecimal characters)"}
          <Input name="replacement" type="password" autoComplete={action === "password" ? "new-password" : "off"} required minLength={action === "password" ? 20 : 64} maxLength={action === "password" ? 1024 : 64} pattern={action === "account-secret" ? "[0-9A-Fa-f]{64}" : undefined} />
        </label>
        <label className="grid gap-1">Confirm replacement<Input name="confirm" type="password" autoComplete="off" required maxLength={1024} /></label>
      </div>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={working}>{working ? "Verifying…" : "Continue"}</Button>
    </form>
  </details>;
}
