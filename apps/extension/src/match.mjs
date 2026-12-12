export function originOf(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname || parsed.hostname.includes('*')) return null;
    return parsed.origin;
  } catch { return null; }
}

export function matchingLogin(website, pageUrl) {
  const saved = savedWebsiteOrigin(website);
  const page = originOf(pageUrl);
  if (!saved || !page) return false;
  const a = new URL(saved), b = new URL(page);
  const isIp = host => host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  // Only the conventional www/apex pair is equivalent. Other subdomains,
  // ports, permission origins and passkey RP matching remain separate.
  return a.port === b.port && (a.hostname === b.hostname
    || (!isIp(a.hostname) && !isIp(b.hostname)
      && (a.hostname === `www.${b.hostname}` || b.hostname === `www.${a.hostname}`)));
}

export function savedWebsiteOrigin(website) {
  if (typeof website !== 'string') return null;
  const value = website.trim();
  if (!value || /[\s\\]/u.test(value) || value.startsWith('//')) return null;
  return originOf(value.includes('://') ? value : `https://${value}`);
}

export function permissionPattern(origin) {
  const valid = originOf(origin);
  if (!valid) return null;
  // Chromium host permissions cannot be scoped to a port. The application
  // itself is still selected by its exact configured origin, including port.
  return `https://${new URL(valid).hostname}/*`;
}

// Search only narrows the provider's saved passkeys and eligible logins.
export function signInResults(items, passkeys, url, { query, kind, usernameOnly, alphabetical }) {
  const eligible = items.filter(item => matchingLogin(item.website, url));
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = (username, ...fields) => {
    const text = (usernameOnly ? [username] : [username, ...fields]).join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  };
  const logins = kind === 'all' || kind === 'login'
    ? eligible.filter(item => matches(item.username, item.title, item.website)) : [];
  const keys = kind === 'login' ? [] : passkeys.filter(entry => {
    const { username, displayName, rpId } = entry.metadata;
    return (kind !== 'pending' || entry.sync?.pending === true)
      && matches(username, entry.title, displayName, rpId, entry.vaultName);
  });
  if (alphabetical) {
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    logins.sort((a, b) => collator.compare(a.username || a.title, b.username || b.title));
    keys.sort((a, b) => collator.compare(a.metadata.username || a.title, b.metadata.username || b.title));
  }
  return {
    logins, keys, available: eligible.length + passkeys.length,
    labels: accountLabels(eligible),
  };
}

// Compute ordinals before search and sorting so narrowing the results cannot
// relabel an account. An older connector or web tab may have no display codes.
export function accountLabels(eligible) {
  const groups = new Map();
  const labels = new Map();
  const vaults = new Map();
  for (const item of eligible) {
    const key = JSON.stringify([item.title, item.username || ''].map(
      value => String(value).trim().toLowerCase(),
    ));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
    if (!vaults.has(item.vaultId)) vaults.set(item.vaultId, vaults.size + 1);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((item, index) => {
      const vault = /^V-[A-F0-9]{10}$/.test(item.vaultCode) ? item.vaultCode
        : item.vaultId ? 'Vault ' + vaults.get(item.vaultId) : 'Current vault';
      const code = /^I-[A-F0-9]{10}$/.test(item.itemCode) ? item.itemCode : '';
      const kind = item.entryId ? 'Related login' : 'Main login';
      labels.set(item, [vault, code, kind, (index + 1) + ' of ' + group.length].filter(Boolean).join(' / '));
    });
  }
  return labels;
}
