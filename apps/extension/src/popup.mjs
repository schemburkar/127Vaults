import { chooseSource } from './source-choice.mjs';
import { connectionHelp, diagnosticReport } from './shared/connection-help.mjs';
import { signInResults, matchingLogin, originOf, permissionPattern } from './match.mjs';
import { probeFrame, fillFrame } from './fill.mjs';
import { freshnessAdvice, sourceStatus } from './source-status.mjs';
import { findUnlockedVaultTab } from './vault-tab.mjs';
import { setupPasskeyPopup } from './popup-passkeys.mjs';

const $ = id => document.getElementById(id);
let vaultOrigin = null;
let targetTab = null;
let vaultTab = null;
let vaultId = null;
let items = [], savedPasskeyEntries = [];
let pending = false;
let choiceVersion = 0;
let choiceTrigger = null;
let selectedSource = null;
let localSources = [];
let sourceSignature = '';
let refreshInProgress = false;
let userSelectedSource = false;
let sourceLoadRevision = 0;
const passkeys = setupPasskeyPopup({ getTab: () => targetTab, getSource: () => selectedSource, status, onSavedPasskeys: entries => {
  if ($('results').hidden || !Array.isArray(entries)) return;
  // Keep keyboard focus on the selected account during background refreshes.
  if (JSON.stringify(savedPasskeyEntries) === JSON.stringify(entries)) return;
  savedPasskeyEntries = entries;
  renderItems();
}, listSavedPasskeys: async origin => {
  if (selectedSource !== 'web') return native({ action: 'passkey.list', source: selectedSource, siteOrigin: origin });
  if (!vaultTab?.id) return [];
  return (await script(vaultTab.id, site => window.__vaultsExtensionActions?.passkeyList(site), [origin], {}, 'MAIN'))[0]?.result || [];
} });

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function setLoading(loading) {
  document.body.dataset.loading = String(loading);
  $('loading-view').hidden = !loading;
}
function showSourceControls(open) {
  $('source-controls').hidden = !open;
  $('change-source').setAttribute('aria-expanded', String(open));
}
function showFreshness() {
  const advice = freshnessAdvice(localSources.find(row => row.id === selectedSource));
  const hint = $('freshness');
  if (hint.textContent !== advice) hint.textContent = advice;
  hint.hidden = !advice || $('results').hidden;
}
function updatePopupView() {
  showFreshness();
  if ($('results').hidden) clearResults();
  const locked = $('results').hidden && ['desktop', 'cli'].includes(selectedSource);
  $('locked-view').hidden = !locked;
  $('unlock-desktop').hidden = selectedSource !== 'desktop';
  $('locked-description').textContent = selectedSource === 'cli' ? 'Unlock the CLI client, then return here to fill a sign-in.' : 'Unlock Desktop to use your saved sign-ins here.';
  const badge = $('source-badge');
  badge.hidden = locked || !selectedSource;
  badge.textContent = selectedSource === 'desktop' ? 'Desktop' : selectedSource === 'cli' ? 'CLI' : 'Web vault';
  badge.title = $('source-state').textContent;
  $('extension-settings').hidden = locked;
  if (locked && !$('status').classList.contains('error')) status('');
}
function errorMessage(error) {
  const code = String(error?.message || error);
  if (/Cannot access|permission|not allowed to access/i.test(code)) return 'Browser access to the vault tab was denied. Use Web connection to grant access to its HTTPS address, then refresh.';
  return connectionHelp(error)?.message || code.replace(/_/g, ' ').slice(0, 150);
}
async function script(tabId, func, args = [], extra = {}, world = 'ISOLATED') {
  return chrome.scripting.executeScript({ target: { tabId, ...extra }, world, func, args });
}
async function configuredOrigin() {
  const stored = await chrome.storage.local.get('vaultOrigin');
  return originOf(stored.vaultOrigin);
}
async function native(request) {
  const response = await chrome.runtime.sendMessage({ kind: 'connector.request', request });
  if (!response?.ok) throw Error(response?.error || 'local connector is unavailable');
  return response.value;
}
function renderItems() {
  if (!$('frames').hidden) cancelFormChoice(false);
  const query = $('search').value.trim();
  const kind = $('credential-kind').value;
  const usernameOnly = $('search-field').value === 'username';
  const alphabetical = $('account-order').getAttribute('aria-pressed') === 'true';
  const { logins: matching, keys: matchingPasskeys, available, labels } = signInResults(
    items, savedPasskeyEntries, targetTab.url, { query, kind, usernameOnly, alphabetical }
  );
  $('clear-search').hidden = !query && kind === 'all' && !usernameOnly && !alphabetical;
  $('items').replaceChildren();
  for (const item of matching) {
    const button = document.createElement('button');
    button.className = 'item';
    button.type = 'button';
    const reference = labels.get(item);
    const label = [item.title, item.username, reference].filter(Boolean).join(', ');
    button.setAttribute('aria-label', 'Fill ' + label + ' on this site');
    const title = document.createElement('span');
    title.textContent = item.title;
    const action = document.createElement('span');
    action.className = 'item-action';
    action.textContent = 'Fill';
    const heading = document.createElement('span');
    heading.className = 'item-heading';
    heading.append(title, action);
    const site = document.createElement('small');
    site.textContent = item.username || item.website;
    button.append(heading, site);
    if (reference) {
      const detail = document.createElement('small');
      detail.className = 'account-reference';
      detail.textContent = reference;
      button.append(detail);
    }
    button.onclick = () => choose(item, button);
    $('items').append(button);
  }
  for (const entry of matchingPasskeys) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'item';
    button.setAttribute('aria-label', `Select passkey for ${entry.metadata.displayName || entry.metadata.username || entry.metadata.rpId}`);
    const heading = document.createElement('span'); heading.className = 'item-heading';
    const title = document.createElement('span'); title.textContent = entry.metadata.displayName || entry.metadata.username || entry.metadata.rpId;
    const action = document.createElement('span'); action.className = 'item-action'; action.textContent = 'Passkey'; heading.append(title, action);
    const detail = document.createElement('small'); detail.textContent = [entry.metadata.rpId, entry.vaultName, entry.sync?.pending ? 'Waiting to sync' : entry.sync?.pending === false ? 'Synced' : ''].filter(Boolean).join(' · ');
    button.append(heading, detail); button.onclick = () => passkeys.selectSaved(entry).catch(error => status(errorMessage(error), true)); $('items').append(button);
  }
  const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
  $('result-count').textContent = matching.length || matchingPasskeys.length
    ? count(matching.length, 'password') + ' / ' + count(matchingPasskeys.length, 'passkey')
    : available ? 'No matches. Reset to see all sign-ins.' : 'No sign-ins for this site. Check your vault source.';
  status('');
}
async function findVaultTab() {
  const tabs = await chrome.tabs.query({});
  return findUnlockedVaultTab(tabs, vaultOrigin, targetTab.id, async id => {
      return (await script(id, () => {
        const actions = window.__vaultsExtensionActions;
        return actions?.status ? actions.status() : actions?.list ? actions.list(location.origin) : null;
      }, [], {}, 'MAIN'))[0]?.result;
  });
}
function licenseNotice(license) {
  if (!license) return '';
  if (license.mode === 'missing') return ' A signed license is required. Ask your server operator.';
  if (license.mode === 'read-only') return ' License expired: server writes are blocked during the 30-day read-only period. Existing logins may still be filled.';
  if (license.mode === 'revoked') return ' License revoked: vault access is blocked. Ask your operator for a replacement license.';
  if (license.mode === 'locked') return ' License locked: vault access is blocked. Ask your operator for a trial or renewed license.';
  return license.expiresAt ? ` License active until ${license.expiresAt.slice(0, 10)}.` : '';
}
async function loadSelectedSource() {
  const revision = ++sourceLoadRevision, sourceId = $('source-select').value;
  const current = () => revision === sourceLoadRevision && selectedSource === sourceId;
  $('results').hidden = true;
  $('native-unlock').hidden = true;
  $('lock-vault').hidden = true;
  selectedSource = sourceId;
  try {
  const source = localSources.find(row => row.id === selectedSource);
  const license = source?.license;
  $('source-state').textContent = selectedSource === 'web' ? 'Web tab session; requires the web app to be open and unlocked.'
    : `${sourceStatus(source)}${licenseNotice(license)}${source?.online === false && selectedSource !== 'desktop' ? ' Offline license status may be stale.' : ''}`;
  $('open-vault').hidden = selectedSource !== 'web' || !vaultOrigin;
  items = []; savedPasskeyEntries = [];
  if (selectedSource !== 'web') {
    try {
      const listed = await native({ action: 'list', source: selectedSource, siteOrigin: originOf(targetTab.url) });
      if (!current()) return;
      items = Array.isArray(listed) ? listed : [];
      $('results').hidden = false;
      $('lock-vault').hidden = false;
      renderItems();
      void passkeys.refreshSaved().catch(error => status(errorMessage(error), true));
    } catch (error) {
      if (!current()) return;
      if (source?.active || source?.localUnlocked) {
        status(`Could not read ${selectedSource} logins: ${errorMessage(error)} Refresh or lock and unlock the client.`, true);
      } else {
        $('native-unlock').hidden = false;
        status(`Open and unlock the ${selectedSource} client to connect.`);
      }
    }
    return;
  }
  const allowed = vaultOrigin && await chrome.permissions.contains({ origins: [permissionPattern(vaultOrigin)] });
  if (!current()) return;
  if (!allowed) {
    $('setup').hidden = false;
    status('Connect your vault web address.');
    return;
  }
  const found = await findVaultTab();
  if (!current()) return;
  vaultTab = found;
  if (!vaultTab) { status('Open and unlock the vault web tab, or choose a local source.'); return; }
  try {
    const license = (await script(vaultTab.id, async () => {
      const response = await fetch('/api/v1/license', { credentials: 'same-origin' });
      return response.ok ? response.json() : null;
    }, [], {}, 'MAIN'))[0]?.result;
    if (!current()) return;
    $('source-state').textContent += licenseNotice(license);
  } catch { /* Older server or unavailable status. */ }
  const result = (await script(vaultTab.id, site => window.__vaultsExtensionActions?.list(site), [originOf(targetTab.url)], {}, 'MAIN'))[0]?.result;
  if (!current()) return;
  if (!result || result.locked) { status('Unlock the vault web tab, or choose a local source.'); return; }
  vaultId = result.vaultId;
  items = Array.isArray(result.items) ? result.items : [];
  $('results').hidden = false;
  $('lock-vault').hidden = false;
  renderItems();
  void passkeys.refreshSaved().catch(error => status(errorMessage(error), true));
  } catch (error) { if (current()) throw error; }
}
async function refresh() {
  if (refreshInProgress || pending) return;
  refreshInProgress = true;
  setLoading(true);
  status('');
  sourceLoadRevision++;
  cancelFormChoice(false);
  const previousOrigin = originOf(targetTab?.url);
  const previousSource = $('source-select').value;
  const storedPreference = (await chrome.storage.local.get('preferredSource')).preferredSource;
  try {
  $('setup').hidden = true;
  $('results').hidden = true;
  $('frames').hidden = true;
  $('lock-vault').hidden = true;
  $('source-panel').hidden = true;
  $('source-select').hidden = true;
  $('refresh-sources').hidden = true;
  $('open-vault').hidden = true;
  targetTab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!targetTab?.id || !originOf(targetTab.url)) {
    status('Open a secure website login page, then click 127Vaults.', true);
    return;
  }
  $('site').textContent = new URL(targetTab.url).host;
  vaultOrigin = await configuredOrigin();
  let connectorError = null;
  try { localSources = (await native({ action: 'sources' })).sources || []; }
  catch (error) { localSources = []; connectorError = error; }
  sourceSignature = JSON.stringify(localSources.map(source => [source.id, source.configured, source.active, source.localUnlocked, source.online]));
  const options = localSources.filter(source => source.configured).map(source => ({
    id: source.id, label: `${source.id === 'desktop' ? 'Desktop' : 'CLI'}${source.active || source.localUnlocked ? '' : ' · locked'}`,
    preferred: source.active || source.localUnlocked,
  }));
  if (vaultOrigin) options.push({ id: 'web', label: 'Web vault', preferred: false });
  $('source-select').replaceChildren();
  for (const option of options) {
    const element = document.createElement('option');
    element.value = option.id;
    element.textContent = option.label;
    $('source-select').append(element);
  }
  if (!options.length) {
    selectedSource = null;
    showSourceControls(true);
    $('setup').hidden = false;
    status(connectorError
      ? 'Local connector unavailable. Check native-host registration, or connect an unlocked web tab.'
      : 'No enrolled local client found. Unlock desktop or CLI, then refresh; or connect an unlocked web tab.');
    return;
  }
  $('source-panel').hidden = false;
  $('source-select').hidden = false;
  $('refresh-sources').hidden = false;
  const choice=chooseSource(options,userSelectedSource?previousSource:storedPreference);
  if (choice.id !== selectedSource || previousOrigin !== originOf(targetTab.url)) clearResults();
  $('source-select').value=choice.id;
  await loadSelectedSource();
  if(choice.fallback) $('source-state').textContent += ' Your preferred source is unavailable; this available source is selected for now. Your preference is retained.';
  } finally { updatePopupView(); setLoading(false); refreshInProgress = false; void passkeys.refresh().catch(error => status(errorMessage(error), true)); }
}
function cancelFormChoice(restoreFocus = true) {
  choiceVersion++;
  const trigger = choiceTrigger;
  choiceTrigger = null;
  $('frames').replaceChildren();
  $('frames').hidden = true;
  if (restoreFocus) {
    status('Fill cancelled. Choose a sign-in to try again.');
    (trigger?.isConnected ? trigger : $('search')).focus();
  }
}

async function choose(item, trigger) {
  if (pending) return;
  cancelFormChoice(false);
  const version = choiceVersion;
  const source = selectedSource;
  const revision = sourceLoadRevision;
  const tabId = targetTab.id;
  const expectedOrigin = originOf(targetTab.url);
  const current = () => version === choiceVersion && revision === sourceLoadRevision &&
    selectedSource === source && targetTab?.id === tabId && !$('results').hidden;
  pending = true;
  try {
    status('Checking the page and login fields…');
    const fresh = await chrome.tabs.get(tabId);
    if (!current()) return;
    if (!matchingLogin(item.website, fresh.url) || fresh.id !== tabId || originOf(fresh.url) !== expectedOrigin) throw Error('The page changed. Reopen 127Vaults on the intended login page.');
    const origin = originOf(fresh.url);
    const probes = await script(targetTab.id, probeFrame, [origin], { allFrames: true });
    if (!current()) return;
    const candidates = probes.filter(row => row.result?.eligible && row.result.frameOrigin === origin);
    if (!candidates.length) {
      const rejected = probes.find(row => row.result?.frameOrigin === origin && row.result?.reason);
      throw Error(rejected?.result.reason || 'No usable login fields were found on this page.');
    }
    const fill = async frameId => {
      if (!current()) return;
      const latest = await chrome.tabs.get(tabId);
      if (!current()) return;
      if (latest.id !== tabId || originOf(latest.url) !== origin || !matchingLogin(item.website, latest.url)) throw Error('The page changed before fill.');
      status('Filling sign-in…');
      const credential = selectedSource === 'web'
        ? (await script(vaultTab.id, async (id, selectedVault, entryId, site) => window.__vaultsExtensionActions?.credential(id, selectedVault, entryId, site), [item.itemId, vaultId, item.entryId || '', origin], {}, 'MAIN'))[0]?.result
        : await native({ action: 'get', source: selectedSource, vaultId: item.vaultId, itemId: item.itemId, entryId: item.entryId || '', siteOrigin: origin });
      if (!current()) return;
      if (!credential || !matchingLogin(credential.website, latest.url) || credential.itemId !== item.itemId || (credential.entryId || '') !== (item.entryId || '')) throw Error('The vault or selected login changed.');
      const filled = (await script(targetTab.id, fillFrame, [origin, { username: credential.username, password: credential.password }], { frameIds: [frameId] }))[0]?.result;
      if (!current()) return;
      if (!filled?.ok) throw Error(filled?.reason || 'The page did not accept the fill.');
      status('');
      $('frames').hidden = true;
      window.close();
    };
    if (candidates.length === 1) await fill(candidates[0].frameId);
    else {
      choiceTrigger = trigger;
      $('frames').replaceChildren();
      const note = document.createElement('p');
      note.id = 'frame-choice-title';
      note.textContent = 'Choose the form for ' + (item.username || item.title) + ' on ' + new URL(origin).host + '.';
      $('frames').append(note);
      for (const candidate of candidates) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = candidate.frameId === 0 ? 'Main page' : `Frame ${candidate.frameId}${candidate.result.focused ? ' (focused)' : ''}`;
        button.onclick = async () => {
          if (pending || !current()) return;
          pending = true;
          $('frames').hidden = true;
          $('frames').replaceChildren();
          try { await fill(candidate.frameId); }
          catch (error) {
            if (current()) {
              status(errorMessage(error), true);
              trigger?.focus();
            }
          } finally {
            pending = false;
            choiceTrigger = null;
          }
        };
        $('frames').append(button);
      }
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'text-button';
      cancel.textContent = 'Cancel fill';
      cancel.onclick = () => cancelFormChoice();
      $('frames').append(cancel);
      $('frames').hidden = false;
      cancel.focus();
      status('Several login forms were found. Choose the correct form.');
    }
  } catch (error) { if (current()) status(errorMessage(error), true); }
  finally { pending = false; }
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('frames').hidden && !pending) {
    event.preventDefault();
    cancelFormChoice();
  }
});

$('connect').onclick = async () => {
  const origin = originOf($('vault-url').value);
  if (!origin) { status('Enter the HTTPS address of your 127Vaults web app.', true); return; }
  try {
    const granted = await chrome.permissions.request({ origins: [permissionPattern(origin)] });
    if (!granted) { status('Vault access was not granted.', true); return; }
    const previous = await configuredOrigin();
    await chrome.storage.local.set({ vaultOrigin: origin });
    const { passkeyOrigins = [], passkeysAllSites = false } = await chrome.storage.local.get(["passkeyOrigins", "passkeysAllSites"]);
    if (previous && previous !== origin && permissionPattern(previous) !== permissionPattern(origin) && !passkeysAllSites && !passkeyOrigins.some(site => permissionPattern(site) === permissionPattern(previous))) {
      await chrome.permissions.remove({ origins: [permissionPattern(previous)] });
    }
    await refresh();
  } catch (error) { status(errorMessage(error), true); }
};
$('source-select').onchange = () => { clearResults(); setLoading(true); status(''); userSelectedSource = true; void chrome.storage.local.set({preferredSource:$('source-select').value}); loadSelectedSource().then(() => { if (!$('results').hidden) showSourceControls(false); return passkeys.refresh(true); }).catch(error => status(errorMessage(error), true)).finally(() => { updatePopupView(); setLoading(false); }); };
$('connection-report').onclick = () => {
  const report = diagnosticReport('extension', {source:selectedSource, connectorAvailable:localSources.length > 0, unlocked:!$('results').hidden});
  const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='127vaults-extension-report.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$('refresh-sources').onclick = () => refresh().catch(error => status(errorMessage(error), true));
$('refresh-setup').onclick = () => refresh().catch(error => status(errorMessage(error), true));
$('unlock-desktop').onclick = async () => {
  try { await native({ action: 'open.desktop', source: 'desktop' }); status('Finish unlocking in Desktop. This popup reconnects automatically.'); }
  catch { status('Open 127Vaults Desktop and unlock it. If it does not open, update the local connector.', true); }
};
$('change-source').onclick = () => showSourceControls($('source-controls').hidden);
$('settings').onclick = () => {
  showSourceControls(true);
  $('extension-settings').open = false;
  $('setup').hidden = false;
  $('vault-url').value = vaultOrigin || '';
  status('Web-tab connection is optional when desktop or CLI is available.');
};
$('open-vault').onclick = async () => {
  const origin = vaultOrigin || originOf($('vault-url').value);
  if (!origin) { $('setup').hidden = false; status('Enter your vault address first.', true); return; }
  await chrome.tabs.create({ url: origin });
};
$('lock-vault').onclick = async () => {
  cancelFormChoice(false);
  try {
    if (selectedSource === 'web') {
      if (!vaultTab?.id) return;
      await script(vaultTab.id, () => window.__vaultsExtensionActions?.lock(), [], {}, 'MAIN');
    } else await native({ action: 'lock', source: selectedSource });
    clearResults();
    $('results').hidden = true;
    $('lock-vault').hidden = true;
    status('Connector locked. Unlock the source before filling again.');
    await passkeys.refresh();
  } catch (error) { status(errorMessage(error), true); }
};
async function refreshLocalItems() {
  const source = selectedSource, revision = sourceLoadRevision;
  if ($('results').hidden || !['desktop', 'cli'].includes(source) || !$('frames').hidden || pending) return;
  const listed = await native({ action: 'list', source, siteOrigin: originOf(targetTab.url) });
  if (source !== selectedSource || revision !== sourceLoadRevision || pending || $('results').hidden || !$('frames').hidden || document.hidden) return;
  const next = Array.isArray(listed) ? listed : [];
  if (JSON.stringify(next) !== JSON.stringify(items)) {
    items = next;
    renderItems();
  }
}

function clearResults() {
  sourceLoadRevision++;
  items = [];
  savedPasskeyEntries = [];
  passkeys.clearSaved();
  resetSearch();
  cancelFormChoice(false);
}

function resetSearch() {
  $('search').value = '';
  $('credential-kind').value = 'all';
  $('search-field').value = 'all';
  $('account-order').setAttribute('aria-pressed', 'false');
  $('items').replaceChildren();
  $('result-count').textContent = '';
}

$('search').oninput = renderItems;
$('credential-kind').onchange = renderItems;
$('search-field').onchange = renderItems;
$('account-order').onclick = event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
  renderItems();
};
$('clear-search').onclick = () => {
  resetSearch();
  renderItems();
  $('search').focus();
};
$('search').onkeydown = event => {
  if (event.key !== 'ArrowDown' || event.isComposing || !$('frames').hidden) return;
  const first = $('items').querySelector('button');
  if (first) {
    event.preventDefault();
    first.focus();
  }
};
refresh().catch(error => status(errorMessage(error), true));
let pollingSources = false;
setInterval(async () => {
  if (document.hidden || document.body.dataset.loading === 'true' || pending || refreshInProgress || pollingSources || !$('frames').hidden) return;
  pollingSources = true;
  try {
    const sources = (await native({ action: 'sources' })).sources || [];
    const next = JSON.stringify(sources.map(source => [source.id, source.configured, source.active, source.localUnlocked, source.online]));
    if (next !== sourceSignature) await refresh();
    else {
      localSources = sources;
      showFreshness();
      await refreshLocalItems();
    }
    void passkeys.refresh().catch(() => {});
    if (!$('results').hidden) void passkeys.refreshSaved().catch(() => {});
  } catch { /* Manual refresh reports connector errors without interrupting the current form. */ }
  finally { pollingSources = false; }
}, 3000);
