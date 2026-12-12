import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from './button';
import { analyzePasswords, breachedPasswords, changePasswordUrl, type HealthFinding, type HealthItem } from './product-features.mjs';

import { categories, reviewFindings, type Category, type ReviewOrder } from './health-review';

type VaultLabel = { vaultId: string; name: string };

export function PasswordHealth({ vaults = [], load, open, close, scope, visit = url => window.open(url, '_blank', 'noopener,noreferrer') }: { vaults?: VaultLabel[]; load: () => Promise<HealthItem[]>; open: (finding: HealthFinding) => void; close: () => void; scope: string; visit?: (url: string) => void }) {
  const [findings, setFindings] = useState<HealthFinding[]>([]);
  const [state, setState] = useState('loading');
  const [breach, setBreach] = useState('unchecked');
  const [category, setCategory] = useState<Category>('All issues');
  const [query, setQuery] = useState('');
  const [vault, setVault] = useState('');
  const [order, setOrder] = useState<ReviewOrder>('priority');
  const selectedVault = vaults.some(row => row.vaultId === vault) ? vault : '';
  const { rows, affectedFields, counts } = useMemo(
    () => reviewFindings(findings, { query, vault: selectedVault, category, order }),
    [findings, query, selectedVault, category, order],
  );
  const labels = new Map(vaults.map(row => [row.vaultId, row.name]));
  function clearFilters() {
    setQuery('');
    setVault('');
    setCategory('All issues');
    setOrder('priority');
  }
  const [revision, setRevision] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController(); controller.current = abort;
    setState('loading'); setBreach('unchecked'); setFindings([]);
    void load().then(items => { if (!abort.signal.aborted) { setFindings(analyzePasswords(items)); setState('done'); } }).catch(() => { if (!abort.signal.aborted) setState('error'); });
    return () => abort.abort();
  }, [load, revision]);
  async function checkBreaches() {
    const abort = controller.current;
    if (!abort || abort.signal.aborted) return;
    setBreach('checking');
    try {
      const items = await load();
      abort.signal.throwIfAborted();
      const breached = await breachedPasswords(items, { signal: abort.signal });
      if (!abort.signal.aborted) { setFindings(analyzePasswords(items, breached)); setBreach('done'); }
    } catch { if (!abort.signal.aborted) setBreach('error'); }
  }
  return <section aria-labelledby="password-health-title" className="password-health min-w-0">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3"><strong>Password health</strong><div className="flex gap-2"><Button variant="ghost" disabled={state === 'loading' || breach === 'checking'} onClick={() => setRevision(value => value + 1)}>Refresh</Button><Button variant="ghost" onClick={close}>Close</Button></div></div>
    <h2 id="password-health-title" className="text-2xl font-bold">Make every password stronger</h2>
    <p className="mt-2 text-sm text-slate-400">{scope}. Short, predictable and reused passwords are checked locally while unlocked.</p>
    <div className="my-5 rounded-xl border border-white/10 p-4"><p className="mb-3 text-sm text-slate-400">Optional breach check with Have I Been Pwned. Only the first five characters of each password’s SHA-1 hash are sent; passwords and full hashes stay on this device.</p><Button variant="secondary" disabled={state !== 'done' || breach === 'checking'} onClick={() => void checkBreaches()}>{breach === 'checking' ? 'Checking breaches…' : 'Check for breached passwords'}</Button><p role="status" className="mt-2 text-xs text-slate-400">{breach === 'done' ? 'Breach check complete. A match means this password appeared in known breaches, not necessarily that this account was breached.' : breach === 'error' ? 'Breach check unavailable. Local findings remain available; try again.' : 'unchecked' === breach ? 'Breached passwords have not been checked.' : 'Checking saved passwords…'}</p></div>
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <label className="grid min-w-0 flex-1 gap-1 text-xs text-slate-300">
        Search findings
        <input className="min-w-0 rounded-lg border border-white/20 bg-[#11162b] p-2 text-sm text-white"
          type="search" placeholder="Title or website" value={query} maxLength={160} spellCheck={false}
          autoComplete="off" onChange={event => setQuery(event.target.value)} />
      </label>
      {vaults.length > 1 && (
        <label className="grid min-w-0 gap-1 text-xs text-slate-300">
          Vault
          <select className="min-w-0 rounded-lg border border-white/20 bg-[#11162b] p-2 text-sm text-white"
            value={selectedVault} onChange={event => setVault(event.target.value)}>
            <option value="">All active vaults</option>
            {vaults.map(row => <option key={row.vaultId} value={row.vaultId}>{row.name}</option>)}
          </select>
        </label>
      )}
      <label className="grid gap-1 text-xs text-slate-300">
        Order findings
        <select className="rounded-lg border border-white/20 bg-[#11162b] p-2 text-sm text-white" value={order}
          onChange={event => setOrder(event.target.value as ReviewOrder)}>
          <option value="priority">Priority</option>
          <option value="title">Item title</option>
        </select>
      </label>
      {(query || selectedVault || category !== 'All issues' || order !== 'priority') &&
        <Button size="sm" variant="ghost" onClick={clearFilters}>Reset review</Button>}
    </div>
    <div role="group" aria-label="Issue categories" className="mb-5 flex flex-wrap gap-2">
      {categories.map(value => (
        <Button key={value} variant={category === value ? 'secondary' : 'ghost'}
          aria-pressed={category === value} onClick={() => setCategory(value)}>
          {value} ({counts.get(value)})
        </Button>
      ))}
    </div>
    {state === 'loading' ? <p role="status">Checking passwords...</p> :
      state === 'error' ? <p role="alert">Could not finish the check. Refresh after syncing.</p> : <>
        <p role="status" className="mb-3 text-sm text-slate-400">
          {affectedFields} affected password {affectedFields === 1 ? 'field' : 'fields'}.{' '}
          {rows.length} saved {rows.length === 1 ? 'item' : 'items'} to review.
        </p>
        {order === 'priority' && rows.length > 0 && <p className="mb-3 text-xs text-slate-400">
          Review known breach matches first, then reused, predictable and short passwords.
          These checks cannot guarantee password strength.
        </p>}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-white/15 text-slate-400">
              <tr><th className="p-3">Item</th><th className="p-3">Issues</th><th className="p-3">Suggested action</th></tr>
            </thead>
            <tbody>
              {rows.map(({ first, fields, priority }) => {
                const changeUrl = changePasswordUrl(first.website);
                const name = labels.get(first.vaultId ?? '');
                return (
                  <tr key={JSON.stringify([first.vaultId, first.itemId])} className="border-b border-white/10 align-top">
                    <td className="p-3">
                      <Button variant="ghost" onClick={() => open(first)}>{first.title}</Button>
                      {name && <p className="mt-1 text-xs text-slate-400">{name}</p>}
                      {changeUrl && <p className="mt-1 break-all text-xs text-slate-400">{new URL(changeUrl).hostname}</p>}
                    </td>
                    <td className="p-3">
                      {fields.map((field, index) => <div key={index} className="mb-3">
                        <strong className="mb-1 block text-xs text-slate-300">{field.label}</strong>
                        <ul>{field.issues.map(issue => <li key={issue} className="mb-1">{issue}</li>)}</ul>
                      </div>)}
                    </td>
                    <td className="p-3">
                      <p className="mb-3 text-slate-400">{priority === 3
                        ? 'Change this password now, and anywhere else you used it.'
                        : priority === 2 ? 'Use a different generated password for every account.'
                        : 'Use a long, unique generated password or random passphrase of at least 16 characters.'}</p>
                      <div className="flex flex-wrap gap-2">
                        {changeUrl && <Button size="sm" variant="secondary" onClick={() => visit(changeUrl)}>Change on website</Button>}
                        <Button size="sm" variant="ghost" onClick={() => open(first)}>Open saved item</Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!rows.length && <p className="p-6 text-slate-400">{query || selectedVault
          ? 'No findings match this search. Reset the review to see all findings.'
          : category === 'Breached' && breach !== 'done' ? 'Run the optional breach check to see these results.'
          : 'No issues found in this category.'}</p>}
        <p className="mt-5 text-xs text-slate-500">
          Website links use /.well-known/change-password. Check the address before continuing.
          If the site does not support this link, open its account security settings.
          After changing the password there, update the saved item here.
        </p>
      </>}
  </section>;
}
