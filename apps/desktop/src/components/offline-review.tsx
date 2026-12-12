import { type OfflineSnapshot, preparationSteps } from "../offline-review";

export function OfflineReview({ snapshot, busy }: { snapshot: OfflineSnapshot | null; busy: boolean }) {
  if (busy) return <p role="status" className="mt-3 text-sm">Reading local sync status...</p>;
  if (!snapshot) return (
    <p role="status" className="mt-3 text-sm text-amber-200">
      Local sync evidence is unavailable. Keep the existing copy and reconnect before switching devices.
    </p>
  );

  const { actions, verifiedAt } = preparationSteps(snapshot);
  const facts = [
    ["Active local vaults", snapshot.activeVaultCount],
    ["Oldest verified sync", verifiedAt?.toLocaleString() ?? "Unavailable"],
    ["Queued changes", snapshot.pending],
    ["Conflicts", snapshot.conflicts],
    ["Vaults with errors", snapshot.syncErrors],
    ["Awaiting verification", snapshot.unverifiedAcknowledgements],
  ];
  return (
    <section className="mt-4 rounded-xl border border-white/10 bg-white/4 p-4 text-sm" aria-labelledby="offline-preparation">
      <h3 className="font-semibold" id="offline-preparation">Before going offline</h3>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-slate-400">{label}</dt>
            <dd className="mt-1 font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {actions.length > 0 ? (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-amber-200">
          {actions.map(action => <li key={action}>{action}</li>)}
        </ul>
      ) : (
        <p className="mt-3">No outstanding issues reported locally. Sync again before disconnecting.</p>
      )}
      <p className="mt-3 text-slate-300">
        A local record cannot prove that offline unlock will work. Confirm you have your unlock credentials,
        keep your current device and disconnect from the network. Try unlocking and opening a recent item
        in each vault you need. Reconnect if anything is missing.
      </p>
    </section>
  );
}
