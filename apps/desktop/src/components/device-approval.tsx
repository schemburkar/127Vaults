import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Input } from "@127vaults/ui";

type DeviceReview = { enrollmentId: string; deviceId: string; fingerprint: string; expiresAt: string };

// Mount only within unlocked Devices settings. Leaving the panel discards the
// code and reviewed identity; approval is always bound to a fresh inspection.
export function DeviceApproval({ errorMessage }: { errorMessage: (error: unknown) => string }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [review, setReview] = useState<DeviceReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [approved, setApproved] = useState(false);
  const inFlight = useRef(false);

  const reset = () => {
    setOpen(false); setCode(""); setReview(null); setError(""); setApproved(false);
  };
  const inspect = async () => {
    if (inFlight.current) return;
    const normalized = code.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{8}$/.test(normalized)) {
      setError("Enter the eight-character code shown on the device you want to register.");
      return;
    }
    inFlight.current = true; setBusy(true); setError(""); setReview(null);
    try {
      setReview(await invoke<DeviceReview>("device_inspect_enrollment", { code: normalized }));
      setCode(normalized);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const approve = async () => {
    if (inFlight.current || !review) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      await invoke("device_approve_enrollment", {
        code, enrollmentId: review.enrollmentId, deviceId: review.deviceId, fingerprint: review.fingerprint,
      });
      setApproved(true); setReview(null); setCode("");
    } catch (failure) {
      setReview(null);
      setError(errorMessage(failure));
    } finally { inFlight.current = false; setBusy(false); }
  };

  if (!open) return <Button className="mt-4" onClick={() => setOpen(true)}>Approve a new device</Button>;
  return <section className="mt-4 grid gap-3 rounded-xl border border-white/10 p-4" aria-label="Approve a new device">
    <h4 className="font-bold">Approve a new device</h4>
    {approved ? <>
      <p role="status">Approved. On the new device, select Check approval, then unlock your vault.</p>
      <Button className="w-fit" variant="secondary" onClick={reset}>Done</Button>
    </> : <>
      <p className="text-sm text-slate-400">On your new browser or device, select Register this device. Enter the code it shows here. Only approve a request you started.</p>
      <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void inspect(); }}>
        <Input aria-label="Device approval code" autoComplete="off" spellCheck={false} maxLength={16} value={code} disabled={busy || !!review} onChange={event => { setCode(event.target.value); setError(""); }} placeholder="Eight-character code" />
        {!review && <Button type="submit" className="w-fit" disabled={busy}>{busy ? "Checking code…" : "Review device"}</Button>}
      </form>
      {review && <div className="grid gap-2 text-sm">
        <p>Confirm the code matches the request on your other device. Compare the device details there too if shown.</p>
        <div>Device ID: <code className="break-all">{review.deviceId}</code></div>
        <div>Signing-key fingerprint: <code className="break-all">{review.fingerprint}</code></div>
        <div>Request expires: {new Date(review.expiresAt).toLocaleTimeString()}</div>
        <Button className="w-fit" disabled={busy} onClick={() => void approve()}>{busy ? "Approving…" : "Approve this device"}</Button>
      </div>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <Button className="w-fit" variant="secondary" disabled={busy} onClick={reset}>Cancel</Button>
    </>}
  </section>;
}
