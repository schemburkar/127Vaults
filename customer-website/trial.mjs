const $ = id => document.getElementById(id);
import { portalApi } from './portal-client.mjs';
const fragment = location.hash.slice(1);
// Pasting a new invitation into this tab changes only the fragment. Reload so
// the new bearer and current page/module version replace the previous view.
window.addEventListener('hashchange', () => {
  if (location.hash) location.reload();
});
const match = /^([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/.exec(fragment);
const params = new URLSearchParams(location.search);
const selected = params.get('request');
const requestId = match?.[1] ?? (/^[a-f0-9]{64}$/.test(selected ?? '') ? selected : null);
const replacementIntent = !match && Boolean(requestId) && params.get('action') === 'replace';
history.replaceState(null, '', !match && requestId
  ? `${location.pathname}?request=${requestId}${replacementIntent ? '&action=replace' : ''}` : location.pathname);
const base = requestId ? `/api/trials/${requestId}` : '';
import { describe, renderPackages, renderInstallerCard } from './package-list.mjs';

const token = match?.[2]; // Memory only; reopen the email link after closing/reloading.
const status = value => { $('trial-status').textContent = value; };
let currentInstallationId = null;
let loadedRecord;
async function api(action = '', value) {
  const response = await fetch(`${base}${action}`, { method: value === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(value === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: value === undefined ? undefined : JSON.stringify(value), cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Error(error.error === 'manage_sign_in_required' ? 'Sign in to Manage with your account to replace this server. An installer setup link cannot authorize retirement.' : error.error === 'installation_changed' ? 'The installation changed. Reload this page before replacing a server.' : error.error === 'replace_in_manage' ? 'Choose Replace server in Manage, then run the installer normally.' : error.error === 'replacement_pending' ? 'Your replacement request is pending. Contact your inviter for the new license.' : error.error === 'license_expired' ? 'Your license has expired. Replacement cannot renew it.' : error.error === 'already_bound' ? 'This trial is already bound to another installation. Contact your inviter.'
      : error.error === 'licensed_major_unavailable' ? 'Downloads for your licensed major version are temporarily unavailable. Contact your inviter.'
      : error.error === 'license_issuer_changed' ? 'Manage cannot verify this installation’s licence with the current release. A licence from a previous release cannot be reused for setup here. This request did not retire your server. Contact your inviter for a fresh setup link for the current release.'
      : error.error === 'access_required' && !token ? 'Sign in to Manage and reopen Downloads and setup, or open your complete invitation link.'
      : 'This action is unavailable. Reopen your invitation email or contact your inviter.');
  }
  return response;
}
function showInstaller(record, { readLink = true } = {}) {
  // Activation/replacement responses contain license state, without a catalogue.
  if (!Array.isArray(record.artifacts)) return;
  const installers = record.artifacts.filter(asset => asset.product === 'installer' && !asset.supporting);
  const available = !record.conversionInstallationId && installers.length > 0;
  $('trial-installer').hidden = !available;
  $('trial-manual').open = !available;
  if (!available) return;
  const commands = {
    Windows: '# Windows (PowerShell)\n.\\127vaults-install.exe',
    Linux: '# Linux\n./127vaults-install',
    macOS: '# macOS (Terminal)\n./127vaults-install',
  };
  const platforms = new Set(installers.map(asset => describe(asset).os));
  $('trial-installer-command').textContent = Object.entries(commands)
    .filter(([platform]) => platforms.has(platform)).map(([, command]) => command).join('\n\n')
    || 'Follow the installer instructions for your package.';
  if (readLink) void loadInstallerLink();
  $('trial-installer-command-help').textContent = 'Copy your setup link below, run the installer from the extracted folder, and paste the link when prompted. The link gives the installer access to your authorized downloads and license setup.';
}
let setupLinkTimer, setupLinkRequest = 0;
function showSetupLink(result) {
  const expired = result.expired || (result.expiresAt && Date.parse(result.expiresAt) <= Date.now());
  $('installer-setup-value').value = expired ? '' : result.link ?? '';
  $('installer-setup-fallback').hidden = !result.link || Boolean(expired);
  $('copy-installer-invitation').hidden = !result.link || Boolean(expired);
  const button = $('generate-installer-link');
  button.hidden = Boolean(result.link && !expired);
  button.textContent = result.link ? 'Generate new setup link' : 'Generate setup link';
  $('installer-invitation-status').textContent = expired ? 'Setup link expired or no longer valid.'
    : result.expiresAt ? 'Expires at ' + new Date(result.expiresAt).toLocaleString() + '.' : '';
  clearTimeout(setupLinkTimer);
  if (result.expiresAt && !expired) setupLinkTimer = setTimeout(() => showSetupLink(result), Date.parse(result.expiresAt) - Date.now() + 1);
}
async function loadInstallerLink(generate = false) {
  const button = $('generate-installer-link');
  const request = ++setupLinkRequest;
  button.disabled = true;
  try {
    const link = await portalApi('installer-link', generate ? { requestId } : { requestId, read: true });
    if (request === setupLinkRequest) showSetupLink(link);
  } catch (error) {
    if (request === setupLinkRequest) $('installer-invitation-status').textContent = error.message;
  } finally {
    if (request === setupLinkRequest) button.disabled = false;
  }
}
$('generate-installer-link').addEventListener('click', () => loadInstallerLink(true));
$('copy-installer-invitation').addEventListener('click', async () => {
  const field = $('installer-setup-value');
  try {
    await navigator.clipboard.writeText(field.value);
    $('installer-invitation-status').textContent = 'Setup link copied. Keep it private.';
  } catch {
    field.select();
  }
});

function showLicense(record) {
  currentInstallationId = record.installationId ?? null;
  if (record.billingAvailable) {
    document.querySelector('.trial-main > .kicker').textContent = 'YOUR SELF-HOSTED SERVER';
    document.querySelector('.trial-main > h1').textContent = 'Set up 127 Vaults';
    document.querySelector('.trial-main > h1 + p').textContent = 'Install your private server and the apps you’ll use to connect to it.';
    $('trial-activate').querySelector('button').textContent = 'Activate my server license';
    $('bind-confirm').nextElementSibling.textContent = 'This is my server. Activation binds the license to this installation.';
  }
  if(record.kind === 'development') {
    document.querySelector('.trial-main > .kicker').textContent='DEVELOPMENT ACCESS';
    document.querySelector('.trial-main > h1').textContent='Your development installation.';
    document.querySelector('.trial-main > h1 + p').textContent='Approved development access through the standard signed-license and installer flow.';
    $('trial-activate').querySelector('button').textContent='Activate development license';
    $('bind-confirm').nextElementSibling.textContent='This is my development server. Activation binds the license to this installation without starting a trial.';
    $('trial-terms').textContent='Development access uses the displayed license expiry. Downloads and updates do not reset the expiry or change the server identity. Keep your backup key safe and separate from encrypted backups.';
  }
  const upgrading = Boolean(record.upgradeOfferedAt && record.installationId && !record.replacementCount && !record.replacementRequest);
  $('trial-upgrade').hidden = !upgrading;
  $('trial-prepare').hidden = Boolean(record.installationId || record.conversionInstallationId);
  $('trial-install').hidden = upgrading || Boolean(record.conversionInstallationId);
  $('trial-conversion').hidden = !record.conversionInstallationId;
  if (record.conversionInstallationId) {
    $('trial-conversion').insertBefore($('trial-activate'), $('trial-conversion').querySelector('pre'));
    $('installation-id').value = record.conversionInstallationId;
    $('installation-id').readOnly = true;
  } else if ($('installation-id').readOnly) {
    $('trial-prepare').insertBefore($('trial-activate'), $('trial-dates'));
    $('installation-id').value = '';
    $('installation-id').readOnly = false;
  }
  $('trial-activate').hidden = Boolean(record.installationId);
  $('trial-license').hidden = !record.installationId;
  $('trial-recovery').hidden = !record.installationId && !record.replacementReady;
  $('current-installation-id').textContent = record.installationId ?? 'No current binding';
  $('retired-installation-id').textContent = record.retiredInstallations?.length ? 'Retired servers: ' + record.retiredInstallations.map(item => item.installationId).join(' · ') : record.retiredInstallationId ? `Retired server: ${record.retiredInstallationId}` : '';
  const expiry = Date.parse(record.expiresAt);
  const expired = Number.isFinite(expiry) && Date.now() >= expiry;
  const expiryText = Number.isFinite(expiry) ? new Date(expiry).toLocaleString() : 'unavailable';
  const installerAvailable = !$('trial-installer').hidden;
  const installNext = installerAvailable
    ? 'Download the installer for your server’s operating system. Generate a private setup link and paste it when the installer asks.'
    : 'Open Manual setup to download and install the server, then activate the license using the installation ID.';
  $('download-subscription').hidden = !record.installationId || expired || Boolean(record.replacementRequest);
  $('replacement-request').hidden = !record.installationId || !Number.isFinite(expiry) || expired;
  $('trial-next').textContent = expired ? 'Review access or renewal in Manage before starting a fresh installation.'
    : record.replacementReady ? 'The previous binding is retired. ' + installNext
    : record.replacementRequest ? 'A replacement request is pending. Contact your inviter to review the request or use the retirement confirmation below if you are ready to start fresh.'
    : record.conversionInstallationId && !record.installationId ? 'Use the existing installation selected at checkout. Open Manual setup to activate its Personal license.'
    : record.installationId ? 'This license is bound to an installation. If setup is incomplete, finish it on that server and check the installed license in local Server Admin. Use Desktop to create the first vault owner or to connect a trusted device.'
    : installNext;
  if (record.personalTrial) {
    document.querySelector('.trial-main > .kicker').textContent = '15-DAY PERSONAL TRIAL';
    document.querySelector('.trial-main > h1').textContent = 'Set up your Personal trial';
    document.querySelector('.trial-main > h1 + p').textContent = 'Set up one private server and connect your trusted devices.';
    $('trial-activate').querySelector('button').textContent = 'Activate my 15-day trial';
    $('bind-confirm').nextElementSibling.textContent = 'Activation binds the license to this installation and starts your 15-day trial.';
    $('trial-terms').textContent = 'Writes stop after 15 days. Reads and exports remain available for 30 more days. Subscribe in Manage to keep using this installation.';
  }
  if (record.replacementReady) {
    $('trial-activate').querySelector('button').textContent = 'Activate existing licence on my new server';
    $('bind-confirm').nextElementSibling.textContent = 'This new server will use my existing licence expiry and limits. This does not start a new trial.';
    $('trial-terms').textContent = 'Your original expiry and limits are unchanged. The new server starts empty; retired server details are retained for licence history.';
  }
  $('download-license').disabled = Boolean(record.replacementRequest);
  $('replacement-status').textContent = expired ? 'The license term has ended. Replacement keeps the original expiry.'
    : record.replacementReady ? 'Previous binding retired. A fresh installation uses the original expiry and limits.'
    : record.replacementRequest ? 'A replacement request is recorded.'
    : record.replacementCount ? 'Retired bindings are listed in the installation history.' : '';
  $('download-replacement-revocation').hidden = record.replacementRevocationAvailable === undefined
    ? !record.replacementRequest && !record.replacementCount && !record.replacementReady
    : !record.replacementRevocationAvailable;
  $('trial-dates').textContent = record.replacementReady ? `License expiry for the replacement is ${expiryText}.`
    : record.installationId ? `Bound to ${record.installationId}. License expiry is ${expiryText}.`
    : record.personalTrial ? `Your 15-day Personal trial starts at activation and includes up to ${record.maxUsers} vault users.`
    : record.kind === 'development' && Number.isFinite(Date.parse(record.entitlementExpiresAt))
      ? `Development access for up to ${record.maxUsers} vault users expires ${new Date(record.entitlementExpiresAt).toLocaleString()}.`
      : `Access includes up to ${record.maxUsers} vault users.` + (record.trialDays === 10 && !record.billingAvailable ? ' The 10-day trial starts at activation.' : '');

}
async function download(action, filename) {
  const response = await api(action); const url = URL.createObjectURL(await response.blob());
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function open() {
  if (!requestId) {
    status('Sign in to the customer portal or open the complete private invitation.');
    $('setup-alternatives').hidden = false;
    return;
  }
  if (match) {
    const { establishInvitationSession } = await import('./portal-client.mjs');
    await establishInvitationSession(requestId, token).then(() => history.replaceState(null, '', `${location.pathname}?request=${requestId}`)).catch(() => {});
  }
  const record = await (await api()).json();
  loadedRecord = record;
  if (record.billingAvailable) {
    const link = document.createElement('a');link.textContent = 'Manage subscription, invoices and payment methods';
    link.href = token ? `/billing#${requestId}.${token}` : `/billing?request=${requestId}`; link.className = 'button primary';
    $('trial-status').after(link);
    $('trial-terms').textContent = 'Your subscription license follows your confirmed paid period. Failed renewals stop writes, then allow 30 days for reads and exports. Your encrypted data is retained.';
  }
  $('trial-content').hidden = false;
  status('Downloads and setup are available for this access record.');
  $('trial-release').textContent = `Release source: ${record.sourceRevision}`;
  showInstaller(record);
  showLicense(record);
  const packages = [], supportingPackages = [], installerPackages = [];
  const supporting = document.createElement('details'); supporting.className = 'trial-disclosure trial-supporting';
  const supportingTitle = document.createElement('summary');
  const supportingCopy = document.createElement('span'); supportingCopy.className = 'trial-disclosure-copy';
  const supportingName = document.createElement('span'); supportingName.className = 'trial-disclosure-title'; supportingName.textContent = 'Verification files and package guides';
  const supportingDescription = document.createElement('span'); supportingDescription.className = 'trial-disclosure-description';
  supportingCopy.append(supportingName, supportingDescription); supportingTitle.append(supportingCopy);
  const supportingBody = document.createElement('div'); supportingBody.className = 'trial-disclosure-body';
  const supportingGrid = document.createElement('div'); supportingGrid.id = 'trial-supporting-artifacts';
  supportingBody.append(supportingGrid); supporting.append(supportingTitle, supportingBody);
  for (const asset of record.artifacts) {
    const card = document.createElement('article'); card.className = 'trial-artifact';
    const heading = document.createElement('h3'); heading.textContent = asset.label;
    const detail = document.createElement('p'); detail.textContent = `${asset.filename} · ${(asset.sizeBytes / 1048576).toFixed(1)} MB`;
    const checksum = document.createElement('code'); checksum.textContent = `SHA-256: ${asset.sha256}`;
    const button = document.createElement('button'); button.type = 'button'; button.className = 'button primary'; button.textContent = 'Download';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await api('/ticket', {});
        // A scoped HttpOnly cookie allows a streamed browser download without a token in the URL.
        const a = document.createElement('a'); a.href = `${base}/artifacts/${asset.id}`; a.download = asset.filename; a.click();
        status('Download requested. Verify its SHA-256 before installation; check browser downloads for completion.');
      } catch (error) { status(error.message); }
      finally { button.disabled = false; }
    });
    if (asset.product === 'installer' && !asset.supporting) {
      installerPackages.push(renderInstallerCard(asset, button));
    } else {
      card.append(heading, detail, checksum, button);
      if (asset.supporting) supportingPackages.push({ asset, card, button });
      else packages.push({ asset, card, button });
    }
  }
  $('trial-installer-artifacts').replaceChildren(...installerPackages);
  supportingDescription.textContent = `${supportingPackages.length} ${supportingPackages.length === 1 ? 'file' : 'files'} · Checksums, release manifests, and setup guides`;
  let layout = 'table';
  const drawPackages = () => {
    renderPackages($('trial-artifacts'), packages, layout);
    if (supportingPackages.length) renderPackages(supportingGrid, supportingPackages, layout);
    for (const view of ['table', 'cards']) $(`trial-layout-${view}`).setAttribute('aria-pressed', String(layout === view));
  };
  for (const view of ['table', 'cards']) $(`trial-layout-${view}`).addEventListener('click', () => { layout = view; drawPackages(); });
  drawPackages();
  if (supportingPackages.length) $('trial-artifacts').after(supporting);
  if (replacementIntent) {
    if (!$('replacement-request').hidden) $('replacement-heading').focus();
    else if (!$('trial-recovery').hidden) $('recovery-heading').focus();
    else status('No current server binding is available to replace. Use the setup options below.');
  }
}
$('trial-activate').addEventListener('submit', async event => {
  event.preventDefault(); if (!$('trial-activate').reportValidity()) return;
  const button = $('trial-activate').querySelector('button'); button.disabled = true;
  try {
    const record = await (await api('/activate', { installationId: $('installation-id').value.trim() })).json();
    loadedRecord = { ...loadedRecord, ...record }; showLicense(loadedRecord);
    status('License binding recorded. Download and install the license on your server.');
    $('license-download-heading').focus();
  }
  catch (error) { status(error.message); }
  finally { button.disabled = false; }
});
$('refresh-license-status').addEventListener('click', async event => {
  const button = event.currentTarget, previous = loadedRecord;
  button.disabled = true;
  try {
    const record = await (await api()).json();
    if (loadedRecord !== previous) return;
    loadedRecord = record;
    const bindingChanged = previous.installationId !== record.installationId
      || previous.replacementReady !== record.replacementReady
      || previous.conversionInstallationId !== record.conversionInstallationId;
    if (bindingChanged) {
      setupLinkRequest++;
      showSetupLink({});
      showInstaller(record, { readLink: false });
      if (!$('trial-installer').hidden) void loadInstallerLink();
    }
    showLicense(record);
    const summary = $('trial-dates').textContent;
    status(record.installationId || record.replacementReady ? summary : 'License status refreshed. No current binding is recorded.');
  } catch (error) { status(error.message); }
  finally { button.disabled = false; }
});

$('download-license').addEventListener('click', () => download('/license', 'trial-license.json').catch(error => status(error.message)));
$('download-subscription').addEventListener('click', () => download('/subscription', 'subscription.json').catch(error => status(error.message)));
$('download-keys').addEventListener('click', () => download('/public-keys', 'trial-issuer-keys.json').catch(error => status(error.message)));
open().catch(error => {
  status(error.message);
  $('setup-alternatives').hidden = false;
});

$('replacement-request').addEventListener('submit', async event => {
  event.preventDefault(); if (!$('replacement-request').reportValidity()) return;
  const button = $('replacement-request').querySelector('button'); button.disabled = true;
  try {
    const record = await (await api('/retire-installation', { installationId: currentInstallationId, retired: $('replacement-retired').checked })).json();
    // Retirement clears the server-side conversion binding. Its compact response omits the conversion field.
    loadedRecord = { ...loadedRecord, ...record, conversionInstallationId: null };
    setupLinkRequest++;
    showSetupLink({});
    $('replacement-retired').checked = false;
    showInstaller(loadedRecord, { readLink: false });
    showLicense(loadedRecord);
    status('Previous server binding retired. Its license expiry and limits carry over to the new installation.');
    if ($('trial-installer').hidden) {
      $('trial-manual').open = true;
      $('trial-manual-heading').focus();
    } else {
      $('trial-recommended-heading').focus();
      await loadInstallerLink(false);
    }
  } catch (error) { status(error.message); } finally { button.disabled = false; }
});
$('download-replacement-revocation').addEventListener('click', () => download('/replacement-revocation', 'replaced-license-revocation.json').catch(error => status(error.message)));
