import { escapeHtml, date, badge, newDirectory, directoryQuery, directoryView, detailsView, reviewQueue, maintenanceHistory, recoveryChecklist, recoveryChecklistView, diagnosticPreview, supportSnapshot } from './directory.js';
import { requestAdmin as api, errorMessage as message } from './api.js';
import { accountActions, showManagementAction } from './management.js';
import { seatSummary } from './seat-summary.mjs';

const root = document.querySelector('#app');
const workspace = root.appendChild(document.createElement('div'));
const titles = { overview: 'Overview', insights: 'Insights', maintenance: 'Maintenance & updates', backups: 'Backups', settings: 'Settings', users: 'Users', invitations: 'Invitations', roles: 'Roles & ownership', devices: 'Devices', connect: 'Connect devices', subscription: 'Subscription', audit: 'Audit' };
const navGroups = [
  ['Server', ['overview', 'insights', 'maintenance', 'backups', 'settings']],
  ['Access', ['users', 'invitations', 'roles', 'devices', 'connect']],
  ['Account', ['subscription', 'audit']],
];
const overviewSections = new Set(['overview', 'maintenance', 'backups', 'settings', 'subscription']);
const resource = () => ({ data: null, loading: false, error: '', checkedAt: null, request: 0, controller: null });
const resources = ['overview', 'insights', 'users', 'devices', 'invitations', 'audit', 'ownership'];
const state = { session: null, section: sectionFromHash(), overview: resource(), insights: resource(), users: newDirectory(), devices: newDirectory(), invitations: newDirectory(), audit: resource(), ownership: resource(), error: '', loginName: '', retryUntil: 0, signingOut: false, generation: 0 };
let sessionTimer;
let loginTimer;

function sectionFromHash() { return Object.hasOwn(titles, location.hash.slice(1)) ? location.hash.slice(1) : 'overview'; }
function cancelRequests() {
  for (const key of resources) {
    state[key].controller?.abort();
    state[key].loading = false;
    state[key].request += 1;
  }
}
function clearSession(error = '') {
  root.querySelectorAll('dialog').forEach(dialog => dialog.remove());
  state.generation += 1;
  cancelRequests();
  clearInterval(sessionTimer);
  state.loginName = state.session?.username ?? state.loginName;
  state.session = null;
  state.overview = resource(); state.insights = resource(); state.users = newDirectory(); state.devices = newDirectory();
  state.invitations = newDirectory(); state.audit = resource(); state.ownership = resource();
  state.error = error;
  state.signingOut = false;
  login();
}
function setSession(session) {
  clearInterval(loginTimer);
  state.retryUntil = 0;
  state.session = session;
  state.section = sectionFromHash();
  state.generation += 1;
  state.error = '';
  clearInterval(sessionTimer);
  sessionTimer = setInterval(updateSessionStatus, 15_000);
  render();
  updateSessionStatus();
  void loadSection();
}
function sessionStatus() {
  if (!state.session) return '';
  const remaining = new Date(state.session.expiresAt).getTime() - Date.now();
  if (remaining <= 0) return 'Session expired';
  const minutes = Math.ceil(remaining / 60_000);
  return `Session expires in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}
function updateSessionStatus() {
  if (!state.session) return;
  if (new Date(state.session.expiresAt).getTime() <= Date.now()) {
    clearSession('Your operator session expired. Sign in again to continue.');
    return;
  }
  const element = document.querySelector('#session-status');
  if (element) {
    const text = sessionStatus();
    if (element.textContent !== text) element.textContent = text;
    element.classList.toggle('session-warning', new Date(state.session.expiresAt).getTime() - Date.now() <= 5 * 60_000);
  }
}
function login() {
  clearInterval(loginTimer);
  workspace.innerHTML = `<main class="login-wrap"><form class="login" id="login-form"><div class="brand"><img src="/brand-mark.svg" width="35" height="35" alt=""><span><img src="/wordmark.svg" width="127" height="40" alt="127 Vaults"><small>Server administration</small></span></div><h1>Sign in to your server</h1><p class="server-origin">${escapeHtml(location.host)}</p><p class="muted">Use your local operator credentials. This session is separate from your vault.</p>${state.error ? `<p class="notice error" role="alert">${escapeHtml(state.error)}</p>` : ''}<label class="field">Operator name<input name="username" autocomplete="username" required value="${escapeHtml(state.loginName)}"></label><label class="field">Password<div class="password-control"><input name="password" aria-label="Password" type="password" autocomplete="current-password" required><button class="button" type="button" id="show-password" aria-label="Show password" aria-pressed="false">Show</button></div></label><p id="caps-lock" class="footnote session-warning" role="status" hidden>Caps Lock is on.</p><button class="button primary" type="submit" id="login-submit">Sign in</button><p id="login-wait" class="footnote" role="status"></p><p class="footnote">Local administration · experimental server<br>Sessions expire after 30 minutes.</p></form></main>`;
  const form = document.querySelector('#login-form');
  const password = form.elements.password;
  const showPassword = document.querySelector('#show-password');
  showPassword.addEventListener('click', () => {
    const show = password.type === 'password'; password.type = show ? 'text' : 'password';
    showPassword.textContent = show ? 'Hide' : 'Show'; showPassword.setAttribute('aria-pressed', String(show));
    showPassword.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  for (const event of ['keydown', 'keyup']) password.addEventListener(event, event => { document.querySelector('#caps-lock').hidden = !event.getModifierState('CapsLock'); });
  const updateWait = () => {
    const seconds = Math.max(0, Math.ceil((state.retryUntil - Date.now()) / 1000));
    const button = document.querySelector('#login-submit');
    if (!button) { clearInterval(loginTimer); return; }
    button.disabled = seconds > 0;
    button.textContent = seconds ? `Try again in ${seconds}s` : 'Sign in';
    document.querySelector('#login-wait').textContent = seconds ? 'The server requires a short wait before another sign-in attempt.' : '';
    if (!seconds) clearInterval(loginTimer);
  };
  updateWait();
  if (state.retryUntil > Date.now()) loginTimer = setInterval(updateWait, 1000);
  form.elements[state.loginName ? 'password' : 'username'].focus();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    if (button.disabled) return;
    const fields = new FormData(form);
    form.querySelectorAll('input,button').forEach(element => { element.disabled = true; });
    button.textContent = 'Signing in…';
    state.loginName = String(fields.get('username'));
    try {
      const session = await api('session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: state.loginName, password: fields.get('password') }) });
      form.reset();
      setSession(session);
    } catch (error) { state.error = message(error); state.retryUntil = Date.now() + (error.retryAfter || 0) * 1000; login(); }
  });
}
function localCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : 'Unavailable';
}
function licenseMode(license) {
  const labels = { active: 'Active on this server', missing: 'No license installed', 'read-only': 'Read-only',
    locked: 'Locked', revoked: 'Revoked on this server' };
  return Object.hasOwn(labels, license?.mode) ? labels[license.mode] : 'License status unavailable';
}
function setupChecklist(overview) {
  const owners = overview.users?.active_owners;
  const license = overview.license;
  const activeLicense = license?.mode === 'active';
  const ownerStatus = owners > 0 ? 'An active vault owner is enrolled.'
    : owners === 0 && overview.users?.users === 0
      ? activeLicense ? 'In Desktop, import the verified connection file and use the installer’s one-time code to create the first owner.'
        : 'Check the locally installed license before using the installer’s one-time owner code.'
      : owners === 0 ? 'No active owner is recorded. Review account status and follow the local owner recovery procedure before attempting bootstrap.'
        : 'Owner enrollment status is unavailable. Refresh Overview or check Users.';
  const mail = overview.configuration?.smtpConfigured;
  const counts = [license?.maxActiveUsers, license?.activeUsers, license?.reservedSeats];
  const seats = counts.every(value => Number.isSafeInteger(value) && value >= 0)
    ? license.maxActiveUsers - license.activeUsers - license.reservedSeats : null;
  const inviteStatus = owners === 0 ? 'Create or recover the vault owner first.'
    : !Number.isSafeInteger(owners) ? 'Refresh Overview to check whether a vault owner is enrolled.'
    : !activeLicense ? 'Review the local license before inviting users.'
    : mail !== true ? 'Check the enrollment email configuration in Settings before inviting users.'
    : seats === null ? 'Refresh Overview to check seat availability before inviting users.'
    : seats <= 0 ? 'Review pending invitations and your licensed user limit.'
    : 'Enrollment email is configured and a user seat is available.';
  const invitePanel = !activeLicense ? 'local-license-heading' : 'enrollment-email-heading';
  const inviteSection = owners === 0 ? 'users' : !activeLicense ? 'subscription' : mail !== true ? 'settings' : 'invitations';
  const ownerNeedsLicense = owners === 0 && overview.users?.users === 0 && !activeLicense;
  return `<section class="panel"><h2>Setup progress</h2><ul class="list setup-status">
    <li><strong>Vault owner.</strong> ${ownerStatus} ${ownerNeedsLicense
      ? '<button type="button" class="text-button" data-section="subscription" data-section-target="local-license-heading">Review local license</button>'
      : '<button type="button" class="text-button" data-section="users">View users</button>'}</li>
    <li><strong>Other devices.</strong> ${overview.activeDevices > 0 ? 'Active device registrations are recorded locally.'
      : overview.activeDevices === 0 ? 'No active devices are registered.' : 'Device enrollment status is unavailable.'}
      On the new device, verify the server connection and request approval from a trusted vault session.
      <button type="button" class="text-button" data-section="connect">Get connection instructions</button></li>
    <li><strong>Invite people.</strong> ${inviteStatus}
      <button type="button" class="text-button" data-section="${inviteSection}" ${['settings', 'subscription'].includes(inviteSection) ? `data-section-target="${invitePanel}"` : ''}>${inviteSection === 'users' ? 'View users'
        : ['settings', 'subscription'].includes(inviteSection) ? !activeLicense ? 'Review local license' : 'Review enrollment email' : 'Open invitations'}</button></li>
    <li><strong>Backup evidence.</strong> ${overview.backup?.lastBackupAt ? 'A local backup receipt is recorded.' : 'No recent backup receipt is available.'}
      <button type="button" class="text-button" data-section="backups">Review backup and recovery</button></li>
  </ul></section>`;
}
function overview() {
  const o = state.overview.data;
  if (!o) return state.overview.loading ? '<section class="panel empty-state" role="status"><h2>Checking your server…</h2><p>Loading API, database and account status.</p></section>' : '<section class="panel empty-state"><h2>Server status is unavailable</h2><p>Retry the check to see current health.</p></section>';
  const backup = o.backup ?? { state: 'unknown' };
  const mismatch = o.schemaVersion !== o.expectedSchemaVersion;
  return `${mismatch ? '<div class="notice error" role="alert"><strong>Database schema needs attention.</strong><p>The installed schema differs from the expected version. Follow the migration runbook before using the server.</p></div>' : ''}<div class="grid"><div class="card"><span class="label">API & database</span><span class="value">${escapeHtml(o.status)}</span>${badge(mismatch ? 'schema mismatch' : 'online')}</div><div class="card"><span class="label">Active vault accounts</span><span class="value">${localCount(o.users?.active_users)}</span><span class="detail">Total account records · ${localCount(o.users?.users)}</span><button class="text-button card-link" data-inspect="users" type="button">View accounts →</button></div><div class="card"><span class="label">Active device registrations</span><span class="value">${localCount(o.activeDevices)}</span><span class="detail">Local device records across accounts</span><button class="text-button card-link" data-inspect="devices" type="button">View devices →</button></div><div class="card"><span class="label">Backup</span><span class="value">${escapeHtml(backup.state)}</span><span class="detail">${escapeHtml(backup.nextAction ?? backup.detail ?? 'No recent status available')}</span><button class="text-button card-link" data-section="backups" type="button">Review backup status →</button></div></div>${licenseSummary(o.license, o.installationState)}${setupChecklist(o)}${reviewQueue(o)}<div class="columns"><section class="panel"><h2>Server details</h2><dl class="details-list"><div><dt>Vault address</dt><dd>${escapeHtml(state.session.vaultOrigin || location.origin)}</dd></div><div><dt>Installed schema</dt><dd>${escapeHtml(o.schemaVersion)}</dd></div><div><dt>Expected schema</dt><dd>${escapeHtml(o.expectedSchemaVersion)}</dd></div></dl><button class="button" type="button" data-section="insights">View server insights</button></section><section class="panel"><h2>Operator access</h2><p class="muted">Signed in as ${escapeHtml(state.session.username)} (${escapeHtml(state.session.role)}). Session expires ${escapeHtml(date(state.session.expiresAt))}.</p></section></div>`;
}
function licenseSummary(license, installationState) {
  const details = license ? `<p>${escapeHtml(licenseMode(license))}${license.plan ? ' · ' + escapeHtml(license.plan) : ''}</p>
    ${license.mode === 'missing' ? '<p>Complete activation with the installer, or install the signed license for this installation from Manage.</p>' : ''}
    ${license.clockState === 'rollback_detected' ? '<p>The server detected clock rollback. Correct its system time and review the local license clock recovery procedure.</p>' : ''}
    ${license.mode === 'locked' && license.clockState !== 'rollback_detected' ? '<p>Check the system time and license expiry. Review the entitlement in Manage if the installed license is no longer valid.</p>' : ''}
    <p>${Number.isSafeInteger(license.activeUsers) && Number.isSafeInteger(license.reservedSeats) ? escapeHtml(seatSummary(license)) : 'Seat usage unavailable' + (Number.isSafeInteger(license.maxActiveUsers) ? ' · ' + license.maxActiveUsers + ' licensed seats' : '')}</p>${license.maxActiveUsers != null ? '<p>Seats cover vault users and pending invitations. Device registrations are counted separately.</p>' : ''}
    ${license.expiresAt ? `<p>License expires ${escapeHtml(date(license.expiresAt))}.</p>` : ''}
    ${license.validation ? `<p>Licence validation: ${escapeHtml(license.validation.state)}. Last successful check: ${escapeHtml(date(license.validation.lastCheckedAt))}. Next scheduled check: ${escapeHtml(date(license.validation.nextCheckAt))}.</p><p>Offline allowance ends ${escapeHtml(date(license.validation.offlineUntil))}. Successful checks run every seven days when the server is used. Initial failures retry after one minute; local owner bootstrap can explicitly retry.</p>` : ''}
    ${license.mode === 'revoked' ? '<p>This installation has a verified local revocation. Writes and new users are disabled; existing users can read encrypted data for export or recovery.</p>' : ''}
    ${license.validation?.lastError ? `<p>Validation failure: ${escapeHtml(license.validation.lastError)}. Check outbound HTTPS/DNS, then rerun local owner setup to retry.</p>` : ''}
    ${license.validation?.state === 'overdue' ? `<p>${license.validation.offlineUntil ? 'The signed offline allowance has ended.' : 'Initial signed online validation is still required.'} Writes and new users are disabled until validation succeeds. Existing licence expiry still applies.</p>` : ''}
    ${license.mode === 'read-only' && license.validation?.state !== 'overdue' && license.readOnlyUntil ? `<p>Read-only access ends ${escapeHtml(date(license.readOnlyUntil))}.</p>` : ''}` : '<p>License status unavailable. Refresh this check and review the license and public issuer configuration on the host.</p>';
  const identity = installationState === 'registered' ? 'Installation identity found in the local database.'
    : installationState === 'missing' ? 'Installation identity is missing. Check the existing host configuration and database before reinitializing.'
      : 'Local installation identity could not be read.';
  return `<section class="panel"><h2 id="local-license-heading" tabindex="-1">Local license and seats</h2><p>${identity}</p>${details}
    <a href="https://manage.127vaults.com/" rel="noreferrer">Manage subscription</a></section>`;
}
function roles() {
  if (!state.session.managementEnabled) {
    return '<section class="panel"><h2>Role changes unavailable</h2><p>Manage roles after updating the server to the current database schema.</p></section>';
  }
  return '<section class="panel"><h2>Account roles</h2><p>Open a user to change their role or request ownership acceptance. At least one active owner must remain.</p><p class="muted">Local operator credentials are managed separately on the server.</p><button class="button" type="button" data-section="users">Open users</button></section>';
}
function backups() {
  if (!state.overview.data) return overview();
  const backup = state.overview.data.backup ?? { state: 'unknown', detail: 'No status available.' };
  return `<p class="muted">Backup visibility for this server. Checked ${escapeHtml(date(state.overview.data.checkedAt))}.</p><section class="panel"><h2>Current backup status</h2><p>${badge(backup.state)}</p><p class="muted">${escapeHtml(backup.detail)}</p>
    ${backup.history ? maintenanceHistory(backup) : `<dl class="details-list">
      <div><dt>Last verified database backup</dt><dd>${escapeHtml(backup.lastBackupAt ? date(backup.lastBackupAt) : 'No record')}</dd></div>
      <div><dt>Last scheduled maintenance attempt</dt><dd>${escapeHtml(backup.lastAttemptAt ? date(backup.lastAttemptAt) + " · " + backup.lastAttemptOperation + " · " + backup.lastAttemptOutcome : "No record")}</dd></div>
      <div><dt>Last database restore rehearsal</dt><dd>${escapeHtml(backup.lastRestoreCheckAt ? date(backup.lastRestoreCheckAt) : 'No record')}</dd></div>
    </dl>`}
    <button class="button" type="button" data-section="maintenance">Open maintenance tasks</button></section>
    <section class="panel"><h2>Cloud backups</h2>
    ${backup.cloud ? `<dl class="details-list"><div><dt>Provider</dt><dd>${backup.cloud.provider === 's3' ? 'Amazon S3' : 'Azure Blob Storage'}</dd></div>
      <div><dt>Last upload</dt><dd>${escapeHtml(date(backup.cloud.uploadedAt))}</dd></div></dl>
      <label class="field">Latest snapshot ID<input id="cloud-snapshot" class="mono" readonly value="${escapeHtml(backup.cloud.snapshot)}"></label>
      <button class="button" type="button" id="copy-cloud-snapshot">Copy snapshot ID</button><p class="footnote" id="cloud-copy-status" role="status"></p>`
      : '<p class="muted">No cloud upload recorded. Store a copy of the encrypted backup pair in your own Amazon S3 bucket or Azure Blob container.</p>'}
    <p class="muted">Use the matching recovery key and snapshot ID to restore on a new server.</p>
    <div class="dialog-actions"><button class="button" type="button" data-maintenance="7">Back up to cloud</button><button class="button" type="button" data-maintenance="8">Schedule cloud backups</button><button class="button" type="button" data-maintenance="9">Restore from cloud</button></div></section>${recoveryChecklistView()}`;
}
function placeholder(name) { return `<section class="panel empty-state"><h2>${escapeHtml(name)} is coming later</h2><p>This area is reserved for a reviewed administration workflow.</p></section>`; }
const maintenanceTasks = [
  [2, 'Back up now', 'Create an encrypted database backup.', 'maintain backup'],
  [1, 'Schedule daily backups', 'Set up recurring encrypted backups.', 'maintain schedule'],
  [6, 'Rehearse a restore', 'Verify a backup in an isolated database.', 'maintain rehearse'],
  [3, 'Renew HTTPS certificate', 'Renew the server certificate using the existing CA.', 'maintain renew-https'],
  [4, 'Preview a server update', 'Review upgrade checks and expected downtime.', 'maintain update'],
  [5, 'Recover to a new installation', 'Restore a backup to a separate destination.', 'recover local'],
  [7, 'Back up to cloud', 'Upload encrypted backups to your Amazon S3 bucket or Azure Blob container.', 'maintain backup-cloud'],
  [8, 'Schedule cloud backups', 'Create and upload an encrypted backup pair daily.', 'maintain schedule-cloud'],
  [9, 'Restore from cloud', 'Download and verify a snapshot before restoring to a new installation.', 'recover cloud'],
];

function maintenance() {
  const data = state.overview.data;
  return `${data ? `<section class="panel"><h2>Server status</h2><dl class="details-list">
    <div><dt>Database schema</dt><dd>${localCount(data.schemaVersion)}</dd></div>
    <div><dt>Last verified database backup</dt><dd>${escapeHtml(date(data.backup?.lastBackupAt))}</dd></div>
    <div><dt>HTTPS certificate expires</dt><dd>${escapeHtml(date(data.configuration?.tlsExpiresAt))}</dd></div>
  </dl></section>` : ''}<section class="panel"><h2>Maintenance tasks</h2><p class="muted">Run these tasks on the server computer.</p><ul class="review-list">
    ${maintenanceTasks.map(([id, label, description]) => `<li><div><h3>${label}</h3><p class="muted">${description}</p></div><button class="button" type="button" data-maintenance="${id}" aria-label="Open instructions for ${label.toLowerCase()}">Open instructions</button></li>`).join('')}
    </ul></section>`;
}

function showMaintenanceTask(trigger) {
  const [id, label, , command] = maintenanceTasks.find(([id]) => String(id) === trigger.dataset.maintenance);
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-labelledby', 'maintenance-title');
  dialog.innerHTML = `<div class="dialog-head"><h2 id="maintenance-title">${label}</h2><form method="dialog"><button class="button" autofocus>Close</button></form></div>
    <p>${[4, 5, 9].includes(id) ? 'Open a terminal in a fresh, verified server bundle.' : 'Open a terminal in the server bundle on the host.'} Run the launcher there.</p>
    ${id >= 7 ? '<p>Configure an S3 or Azure Blob remote in rclone on the host.</p>' : ''}
    <p class="muted">Add <code>--docker</code> to select Docker directly, or choose Docker or Podman when prompted.</p>
    ${[['Windows PowerShell', '.\\install.ps1'], ['Linux or macOS', 'sh ./install.sh']].map(([platform, launcher]) => `<label class="field">${platform}<input class="mono" readonly value="${launcher} ${command}"></label>
      <button class="button" type="button" data-copy-launcher aria-label="Copy command for ${platform}">Copy command</button>`).join('')}
    ${id === 4 ? '<p><a href="https://manage.127vaults.com/" rel="noreferrer">Open downloads in Manage</a></p>' : ''}
    <p class="footnote" role="status"></p>`;
  root.append(dialog);
  dialog.addEventListener('close', () => { dialog.remove(); (trigger.isConnected ? trigger : document.querySelector('#page-title'))?.focus(); }, { once: true });
  dialog.querySelectorAll('[data-copy-launcher]').forEach(button => button.onclick = async () => {
    const input = button.previousElementSibling.querySelector('input');
    const status = dialog.querySelector('[role="status"]');
    try { await navigator.clipboard.writeText(input.value); status.textContent = 'Command copied.'; }
    catch { input.focus(); input.select(); status.textContent = 'Copy the selected command.'; }
  });
  dialog.showModal();
}

function subscription() {
  const data = state.overview.data;
  return data ? licenseSummary(data.license, data.installationState) : overview();
}

function settings() {
  const configuration = state.overview.data?.configuration;
  if (!state.overview.data) return overview();
  if (!configuration) return '<section class="panel"><h2>Server configuration is unavailable</h2><p>Refresh after checking the server version.</p></section>';
  const configured = value => value ? 'Configured' : 'Not configured';
  return `<section class="panel"><h2>Server configuration</h2><dl class="details-list">
    <div><dt>Operator accounts</dt><dd>${escapeHtml(configuration.operatorCount)}</dd></div>
    <div><dt>HTTPS certificate expires</dt><dd>${escapeHtml(date(configuration.tlsExpiresAt))}</dd></div>
    <div><dt id="enrollment-email-heading" tabindex="-1">Enrollment email (SMTP)</dt><dd>${configured(configuration.smtpConfigured)}</dd></div>
    <div><dt>Subscription refresh</dt><dd>${configured(configuration.subscriptionRefreshConfigured)}</dd></div>
    </dl><p>Enrollment uses email verification. To set up enrollment email, run the installer on the server computer, select Server and choose enrollment email. Have your provider’s SMTP hostname, username, password and verified sender address ready.</p>
    <p class="muted">Edit deployment settings and operator credentials from the server host. Apply changes using the installation runbook.</p></section>
    ${diagnosticPreview(state.overview.data)}
    <section class="panel"><h2>Network access</h2><p id="network-access-status" role="status">Checking the configured server address…</p>
    <dl class="details-list">
      <div><dt>This computer only</dt><dd>Use the vault on the server computer.</dd></div>
      <div><dt>Home network</dt><dd>Connect from devices that can reach your server’s private network address.</dd></div>
      <div><dt>Tailscale</dt><dd>Connect from devices with access to your server on your tailnet.</dd></div>
    </dl>
    <div id="network-access-change" hidden><p>Choose an additional way to reach this vault, then run the displayed command with the current meta-installer on the server computer. Tailscale requires a signed-in Tailscale app and CLI. Home network requires this computer’s private IPv4 address.</p>
    <label>Add access via <select id="network-access-mode"><option value="this-computer">This computer (loopback)</option><option value="home-network">Home network</option><option value="tailscale">Tailscale</option></select></label>
    <label id="network-lan-field" hidden>Private IPv4 address <input id="network-lan-address" inputmode="decimal" maxlength="15"></label>
    <p>Keep using your original vault URL to approve devices enrolling at the new address. Adding an address renews the HTTPS leaf certificate and restarts the vault and relay. Server Admin then uses <code>https://127.0.0.1:12781/admin/</code>.</p>
    <pre><code id="network-access-command"></code></pre>
    <p>The vault uses port 12780 in every mode. With home-network or Tailscale access, Server Admin uses the server computer’s loopback address on port 12781. In this-computer-only mode, Admin shares port 12780.</p>
    </div></section>`;
}
function connectDevices() {
  return '<section class="panel"><h2>Share server connection</h2><button class="button primary" id="add-person">Add a person</button><p id="connection-readiness" role="status">Checking the configured address and certificate…</p><p>Share the connection file with people who can reach your server. It contains the server address and public certificate.</p><p>In Desktop, choose <strong>Import server connection</strong>. New users also need an invitation.</p><button class="button primary" id="download-connection">Download connection file</button><button class="button" id="download-public-ca">Download public CA and fingerprint</button><output id="public-ca-fingerprint"></output><p id="connection-status" role="status" aria-live="polite"></p></section>';
}
const activityMetrics = {
  signingIn: ['Accounts signed in', 'Counts unique accounts each day from retained online sessions.'],
  accounts: ['Accounts created', 'Counts current account records by creation date.'],
  devices: ['Devices added', 'Counts current device records by registration date.'],
};
const activityDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

function activityChart(activity, metric) {
  const max = Math.max(1, ...activity.map(day => day[metric]));
  return activity.map(day => `<div class="activity-row"><dt>${escapeHtml(activityDate.format(new Date(day.day)))}</dt>
    <dd><meter min="0" max="${max}" value="${day[metric]}" aria-hidden="true"></meter><span>${day[metric]}</span></dd></div>`).join('');
}

function insights() {
  const data = state.insights.data;
  if (!data) return '';
  const metric = state.insights.metric ?? 'signingIn';
  const storageUnit = data.storageBytes >= 1024 ** 3 ? 'GiB' : 'MiB';
  const storage = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(data.storageBytes / (1024 ** (storageUnit === 'GiB' ? 3 : 2)));
  const rows = [
    ['Pending enrollment', data.accounts.pending, 'data-inspect="users" data-status="pending"'],
    ['Suspended accounts', data.accounts.suspended, 'data-inspect="users" data-status="suspended"'],
    ['Sign-in restrictions', data.accounts.blocked, 'data-inspect="users" data-sign-in="blocked"'],
    ['Pending devices', data.devices.pending, 'data-inspect="devices" data-status="pending"'],
    ['Credential rotation required', data.devices.rotationRequired, 'data-inspect="devices" data-status="active" data-credential="rotation_required"'],
    ['Stale device credentials', data.devices.stale, 'data-inspect="devices" data-status="active" data-credential="stale"'],
    ['Unknown device protection', data.devices.unknownProtection, 'data-inspect="devices" data-status="active" data-protection="unknown"'],
  ];
  return `<div class="columns"><section class="panel"><h2>Account & device status</h2><ul class="review-list insight-list">
    ${rows.map(([label, count, filter]) => `<li><button class="text-button" type="button" ${filter}>${label} <span class="insight-count">${count}</span></button></li>`).join('')}</ul></section>
    <section class="panel"><h2>Database storage</h2><p class="insight-storage">${storage} ${storageUnit}</p><p class="muted">Space used by vault tables and indexes in PostgreSQL.</p>
    <button class="button" type="button" data-section="backups">Review backups</button></section></div>
    <section class="panel"><h2>Daily activity</h2><p class="muted">Last 14 complete days · UTC</p>
    <div class="field activity-metric"><label for="activity-metric">Metric</label><select id="activity-metric">${Object.entries(activityMetrics).map(([key, [label]]) =>
      `<option value="${key}" ${metric === key ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    <p class="muted" id="activity-description">${activityMetrics[metric][1]}</p><dl class="activity-chart" id="activity-chart">${activityChart(data.activity, metric)}</dl></section>`;
}

const views = { maintenance, insights, subscription, connect: connectDevices, overview, users: () => directoryView('users', state.users), invitations: () => directoryView('invitations', state.invitations), roles: () => roles() + ownershipView(), devices: () => directoryView('devices', state.devices), backups, settings, audit: auditView };
function currentResource() { return overviewSections.has(state.section) ? state.overview : ['insights', 'users', 'devices', 'invitations'].includes(state.section) ? state[state.section] : state.session.managementEnabled && state.section === 'audit' ? state.audit : state.session.managementEnabled && state.session.role === 'owner' && state.section === 'roles' ? state.ownership : null; }
function auditView() {
  if (!state.session.managementEnabled) return placeholder('Audit');
  const events = state.audit.data?.events || [];
  const outcome = state.audit.outcome || '';
  const filters = `<form id="audit-filters" class="filters">
    <div class="field"><label for="audit-outcome">Outcome</label><select name="outcome" id="audit-outcome">
      <option value="">All outcomes</option>
      <option value="accepted" ${outcome === 'accepted' ? 'selected' : ''}>Accepted</option>
      <option value="denied" ${outcome === 'denied' ? 'selected' : ''}>Denied</option>
    </select></div><button class="button" type="submit">Apply filter</button>
    <button id="audit-export" class="button" type="button" ${state.audit.loading || !events.length ? 'disabled' : ''}>Download redacted JSON</button>
  </form>`;
  return `<section class="panel"><h2>Recent management actions</h2><p class="muted">Up to 100 actions matching the selected outcome. The redacted download contains action, outcome and time for those events.</p>${filters}<div class="table-wrap"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Outcome</th><th>Target ID</th></tr></thead><tbody>${events.map(event => `<tr><td>${escapeHtml(date(event.createdAt))}</td><td>${escapeHtml(event.actor)}</td><td>${escapeHtml(event.action)}</td><td>${escapeHtml(event.outcome)}</td><td class="mono">${escapeHtml(event.targetId || 'Installation')}</td></tr>`).join('')}</tbody></table></div>${!events.length ? '<p>No matching actions loaded.</p>' : ''}</section>`;
}
function ownershipView() {
  if (!state.session.managementEnabled || state.session.role !== 'owner') return '';
  const grants = state.ownership.data?.grants || [];
  return `<section class="panel"><h2>Pending ownership requests</h2><p class="muted">Recipients accept in their vault web app after a fresh unlock. Requests expire after 24 hours.</p>${grants.map((grant, index) => `<div class="refresh-bar"><p>${escapeHtml(grant.username)} · expires ${escapeHtml(date(grant.expiresAt))}</p><button class="button" data-cancel-grant="${index}" type="button">Cancel request</button></div>`).join('')}${!grants.length ? '<p>No pending ownership requests loaded.</p>' : ''}</section>`;
}
function render({ focus = '' } = {}) {
  if (!state.session) return;
  const active = document.activeElement;
  const previousFocus = active?.id || '';
  const navFocus = active?.dataset.section;
  const view = Object.hasOwn(views, state.section) ? views[state.section] : null;
  if (!view) return;
  const data = currentResource();
  const directory = ['users', 'devices', 'invitations'].includes(state.section);
  workspace.innerHTML = `<a class="skip-link" href="#main-content">Skip to content</a><div class="shell"><aside class="sidebar"><div class="brand"><img src="/brand-mark.svg" width="35" height="35" alt=""><span><img src="/wordmark.svg" width="127" height="40" alt="127 Vaults"><small>Server administration</small></span></div><nav class="nav" aria-label="Admin sections">${navGroups.map(([label, sections]) => `<div class="nav-group"><span class="nav-label">${label}</span>${sections.map(key => `<button type="button" data-section="${key}" class="${state.section === key ? 'active' : ''}" ${state.section === key ? 'aria-current="page"' : ''}>${titles[key]}</button>`).join('')}</div>`).join('')}</nav><div class="sidebar-foot"><span class="server-origin">${escapeHtml(location.host)}</span></div></aside><main class="main" id="main-content" tabindex="-1"><header class="top"><div><h1 id="page-title" tabindex="-1">${titles[state.section]}</h1></div><div class="top-actions"><div><span class="operator">${escapeHtml(state.session.username)} · ${escapeHtml(state.session.role)}</span><span id="session-status" class="sub" role="status">${escapeHtml(sessionStatus())}</span></div><button class="button" id="signout" ${state.signingOut ? 'disabled' : ''}>${state.signingOut ? 'Signing out…' : 'Sign out'}</button></div></header>${state.error ? `<p class="notice error" role="alert">${escapeHtml(state.error)}</p>` : ''}${data ? `<div class="refresh-bar"><p class="muted" role="status">${data.loading ? 'Refreshing server data…' : data.checkedAt ? 'Last loaded ' + escapeHtml(date(data.checkedAt)) : 'Ready to check server data'}</p><button class="button" id="refresh-data" type="button" ${data.loading ? 'disabled' : ''}>${data.loading ? 'Refreshing…' : 'Refresh'}</button></div>` : ''}${!directory && data?.error ? `<div class="notice error" role="alert"><p>${escapeHtml(data.error)}</p>${data.data ? '<p>Showing the last loaded data. Current server health is unconfirmed.</p>' : ''}<button class="button" id="retry-data" type="button">Try again</button></div>` : ''}${view()}</main></div>`;
  document.querySelectorAll('[data-section]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.section, button.dataset.sectionTarget)));
  document.querySelectorAll('[data-maintenance]').forEach(button => button.onclick = () => showMaintenanceTask(button));
  document.querySelector('#copy-cloud-snapshot')?.addEventListener('click', async () => {
    const input = document.querySelector('#cloud-snapshot');
    const status = document.querySelector('#cloud-copy-status');
    try { await navigator.clipboard.writeText(input.value); status.textContent = 'Snapshot ID copied.'; }
    catch { input.focus(); input.select(); status.textContent = 'Copy the selected snapshot ID.'; }
  });
  document.querySelector('#activity-metric')?.addEventListener('change', event => {
    const metric = event.target.value;
    if (!Object.hasOwn(activityMetrics, metric)) return;
    state.insights.metric = metric;
    document.querySelector('#activity-description').textContent = activityMetrics[metric][1];
    document.querySelector('#activity-chart').innerHTML = activityChart(state.insights.data.activity, metric);
  });
  document.querySelectorAll('[data-inspect]').forEach(button => button.addEventListener('click', () => {
    const filters = {};
    for (const key of ['status', 'credential', 'protection', 'signIn']) if (button.dataset[key]) filters[key] = button.dataset[key];
    inspectDirectory(button.dataset.inspect, filters);
  }));
  document.querySelector('.skip-link').addEventListener('click', event => { event.preventDefault(); document.querySelector('#main-content').focus(); });
  document.querySelector('#signout').addEventListener('click', signOut);
  document.querySelector('#refresh-data')?.addEventListener('click', () => loadSection(true, 'refresh-data'));
  document.querySelector('#retry-data')?.addEventListener('click', () => loadSection(true, 'refresh-data'));
  document.querySelector('#add-person')?.addEventListener('click',event=>{
    if(!state.session.managementEnabled){document.querySelector('#connection-readiness').textContent='Invitation management is not configured on this server.';return;}
    showManagementAction(root,state.session,{action:'invitation.create',label:'Add a person',detail:'Invite up to 10 people and share the joining kit after confirming.'},null,refreshAfterManagement,event.currentTarget);
  });
  if(state.section==='connect') api('connection-check').then(value=>{const target=document.querySelector('#connection-readiness');if(target)target.textContent=value.sharing+' Certificate: '+value.certificateState+'. '+value.browserTrust;}).catch(()=>{const target=document.querySelector('#connection-readiness');if(target)target.textContent='Cannot verify the configured address or public certificate. Check server TLS settings before sharing.';});
  if (state.section === 'settings' && document.querySelector('#network-access-status')) {
    api('connection-check').then(value => {
      const target = document.querySelector('#network-access-status');
      if (target) target.textContent = `${value.serverUrl} — ${value.sharing}`;
      const change = document.querySelector('#network-access-change');
      if (change) {
        change.hidden = false;
        const mode = change.querySelector('#network-access-mode');
        const address = change.querySelector('#network-lan-address');
        const update = () => {
          const lan = mode.value === 'home-network';
          change.querySelector('#network-lan-field').hidden = !lan;
          const ip = address.value.trim();
          const valid = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip) &&
            /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(part => Number(part) <= 255);
          change.querySelector('#network-access-command').textContent = lan && !valid
            ? 'Enter the server computer’s private IPv4 address.'
            : `127vaults-install --local-server ${mode.value}${lan ? ` --endpoint ${ip}` : ''}`;
        };
        mode.addEventListener('change', update);
        address.addEventListener('input', update);
        update();
      }
    }).catch(() => {
      const target = document.querySelector('#network-access-status');
      if (target) target.textContent = 'The configured server address could not be verified.';
    });
  }
  document.querySelector('#download-connection')?.addEventListener('click', async event => {
    const button = event.currentTarget, status = document.querySelector('#connection-status');
    button.disabled = true;
    try {
      const value = await api('server-connection');
      const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = '127vaults.127vaults-server'; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = 'Connection file downloaded. Share it only through a channel your recipients trust.';
    } catch (error) { status.textContent = error.code === 'connection_unavailable' ? 'The public server certificate is unavailable or does not match this server. Check the server TLS configuration.' : message(error); }
    finally { button.disabled = false; }
  });
  document.querySelector('#download-public-ca')?.addEventListener('click', async () => {
    const target = document.querySelector('#public-ca-fingerprint');
    try {
      const connection = await api('server-connection');
      target.textContent = 'SHA-256 of exact PEM file bytes: ' + connection.caSha256 + '. Independently compare this before trusting the CA. Browser certificate viewers may show a different DER fingerprint.';
      const url = URL.createObjectURL(new Blob([connection.caCertificate], {type:'application/x-pem-file'}));
      const link=document.createElement('a');link.href=url;link.download='127vaults-public-ca.crt';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch { target.textContent='Public certificate unavailable. Check the server TLS configuration.'; }
  });
  if (directory) bindDirectory(state.section);
  document.querySelector('#audit-filters')?.addEventListener('submit', event => {
    event.preventDefault();
    state.audit.outcome = new FormData(event.currentTarget).get('outcome');
    state.audit.data = null;
    state.audit.checkedAt = null;
    void loadSection(true, 'audit-outcome');
  });
  document.querySelector('#diagnostic-download')?.addEventListener('click', () => {
    const overview = state.overview.data;
    if (!overview || state.section !== 'settings' || !state.session) return;
    const content = JSON.stringify(supportSnapshot(overview), null, 2);
    const status = document.querySelector('#diagnostic-status');
    if (document.querySelector('#diagnostic-preview').textContent !== content) {
      status.textContent = 'The server status changed. Refresh and review the updated summary.';
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = '127vaults-support-summary.json';
      link.click();
      status.textContent = 'Check your downloads. No information was sent to support.';
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  document.querySelector('#recovery-checklist')?.addEventListener('click', () => {
    const overview = state.overview.data;
    if (!overview || state.section !== 'backups' || !state.session) return;
    const text = recoveryChecklist(overview.backup, overview.checkedAt);
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    link.href = url;
    link.download = '127vaults-recovery-checklist.txt';
    try {
      link.click();
      document.querySelector('#recovery-checklist-status').textContent =
        'Open the downloaded text file to print it. Keep your backup key separate.';
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  document.querySelector('#audit-export')?.addEventListener('click', () => {
    const events = state.audit.data.events.map(({ action, outcome, createdAt }) => ({ action, outcome, createdAt }));
    const url = URL.createObjectURL(new Blob([JSON.stringify({ events }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '127vaults-admin-audit.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  if (state.session.managementEnabled && ['users', 'invitations'].includes(state.section)) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'button primary'; button.textContent = 'Invite users';
    button.onclick = () => showManagementAction(root, state.session, { action: 'invitation.create', label: 'Invite users', detail: 'Invite up to 10 people. Each recipient verifies their email during setup.' }, null, refreshAfterManagement, button);
    document.querySelector('#page-title').parentElement.append(button);
  }
  document.querySelectorAll('[data-cancel-grant]').forEach(button => {
    const grant = state.ownership.data.grants[Number(button.dataset.cancelGrant)];
    button.onclick = () => showManagementAction(root, state.session, { action: 'ownership.cancel', label: 'Cancel ownership request', detail: 'The recipient can no longer accept this request. Existing ownership is unchanged.' }, grant.grantId, refreshAfterManagement, button);
  });
  updateSessionStatus();
  const target = focus || previousFocus;
  const element = target ? document.getElementById(target) : navFocus ? document.querySelector(`.nav [data-section="${navFocus}"]`) : null;
  if (element && !element.disabled) element.focus({ preventScroll: !focus });
}
function navigate(section, target = 'page-title') {
  if (!Object.hasOwn(titles, section) || !state.session) return;
  state.section = section;
  if (location.hash !== `#${section}`) history.replaceState(null, '', `#${section}`);
  render({ focus: target });
  if (!document.getElementById(target)) document.getElementById('page-title')?.focus();
  void loadSection();
}
window.addEventListener('hashchange', () => navigate(sectionFromHash()));
async function loadSection(force = false, focus = '') {
  const section = state.section;
  const key = overviewSections.has(section) ? 'overview' : section === 'roles' ? 'ownership' : section;
  if (['ownership','audit'].includes(key) && (!state.session?.managementEnabled || key === 'ownership' && state.session.role !== 'owner')) return;
  if (!resources.includes(key) || !state.session) return;
  const entry = state[key];
  if (!force && (entry.data || entry.loading)) return;
  entry.controller?.abort();
  const controller = new AbortController();
  entry.controller = controller;
  const request = ++entry.request;
  const generation = state.generation;
  entry.loading = true; entry.error = '';
  render({ focus: focus === 'directory-search' ? '' : focus });
  try {
    const query = ['users', 'devices', 'invitations'].includes(key) ? directoryQuery(key, entry)
      : key === 'audit' && entry.outcome ? new URLSearchParams({ outcome: entry.outcome }) : '';
    const data = await api(key + (query ? '?' + query : ''), { signal: controller.signal });
    if (entry.request !== request || state.generation !== generation) return;
    entry.data = data; entry.checkedAt = new Date().toISOString();
    if (['users','devices','invitations'].includes(key)) entry.page = data.page;
  } catch (error) {
    if (controller.signal.aborted || entry.request !== request || state.generation !== generation) return;
    if (error.status === 401) { clearSession('Your operator session expired or the server restarted. Sign in again to continue.'); return; }
    entry.error = message(error);
  } finally {
    if (entry.request === request && state.generation === generation) {
      entry.loading = false; entry.controller = null;
      if ((state.section === key || key === 'overview' && overviewSections.has(state.section) || key === 'ownership' && state.section === 'roles') && state.session) render({ focus });
    }
  }
}
function bindDirectory(kind) {
  const entry = state[kind];
  const form = document.querySelector('#directory-filters');
  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = new FormData(form);
    const q = String(fields.get('q') ?? '').trim();
    const status = String(fields.get('status') ?? '');
    const filter = kind === 'users' ? 'role' : kind === 'devices' ? 'protection' : null;
    entry.filters = { ...entry.filters, q, status, sort: String(fields.get('sort') ?? 'newest'), ...(kind === 'devices' ? { credential: String(fields.get('credential') ?? '') } : {}), ...(filter ? { [filter]: String(fields.get(filter) ?? '') } : {}) };
    if (kind === 'users') entry.filters.signIn = String(fields.get('signIn') ?? '');
    entry.page = 1; entry.data = null;
    void loadSection(true, 'directory-search');
  });
  document.querySelector('#clear-filters').addEventListener('click', () => {
    entry.filters = { ...newDirectory().filters, pageSize: entry.filters.pageSize, sort: entry.filters.sort };
    entry.accountName = ''; entry.page = 1; entry.data = null;
    void loadSection(true, 'directory-search');
  });
  document.querySelector('#clear-account')?.addEventListener('click', () => {
    entry.filters.accountId = ''; entry.accountName = ''; entry.page = 1; entry.data = null;
    void loadSection(true, 'directory-search');
  });
  document.querySelector('#page-size').addEventListener('change', event => {
    entry.filters.pageSize = Number(event.target.value); entry.page = 1; entry.data = null;
    void loadSection(true, 'page-size');
  });
  const changePage = page => { entry.page = page; entry.data = null; void loadSection(true, 'directory-summary'); };
  document.querySelectorAll('[data-page-change]').forEach(button => button.addEventListener('click', () => changePage(entry.data.page + Number(button.dataset.pageChange))));
  document.querySelector('#page-jump')?.addEventListener('submit', event => { event.preventDefault(); changePage(Number(new FormData(event.currentTarget).get('page'))); });
  document.querySelectorAll('[data-details]').forEach(button => button.addEventListener('click', () => showDetails(kind, entry.data[kind][Number(button.dataset.details)], button)));
  document.querySelectorAll('[data-account]').forEach(button => button.addEventListener('click', () => accountDevices(entry.data.users[Number(button.dataset.account)])));
}
function accountDevices(account) {
  state.devices.request += 1;
  state.devices.controller?.abort();
  state.devices = newDirectory();
  state.devices.filters.accountId = account.id;
  state.devices.accountName = account.displayName || account.username;
  navigate('devices');
}
function inspectDirectory(kind, filters = {}) {
  if (!['users', 'devices', 'invitations'].includes(kind)) return;
  state[kind].request += 1;
  state[kind].controller?.abort();
  state[kind] = newDirectory();
  state[kind].filters = { ...state[kind].filters, ...filters };
  navigate(kind);
}
function refreshAfterManagement() {
  for (const key of resources) {
    const entry = state[key];
    entry.controller?.abort();
    entry.request += 1;
    Object.assign(entry, { controller: null, loading: false, data: null, checkedAt: null, error: '' });
  }
  void loadSection(true, 'page-title');
  if (state.section === 'connect') render({ focus: 'page-title' });
}

function showDetails(kind, item, trigger) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = detailsView(kind, item);
  const dialog = wrapper.firstElementChild;
  root.append(dialog);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (!root.querySelector('dialog[open]')) (trigger.isConnected ? trigger : document.querySelector('#page-title'))?.focus();
  }, { once: true });
  dialog.querySelector('#close-details').addEventListener('click', () => dialog.close());
  dialog.querySelector('#copy-id').addEventListener('click', async () => {
    const status = dialog.querySelector('#copy-status');
    try { await navigator.clipboard.writeText(item.id); status.textContent = 'ID copied.'; }
    catch { status.textContent = 'Select the ID above and copy it manually.'; dialog.querySelector('input').focus(); dialog.querySelector('input').select(); }
  });
  dialog.querySelector('#details-devices')?.addEventListener('click', () => { dialog.close(); accountDevices(item); });
  if (state.session.managementEnabled) {
    const actions = accountActions(kind, item, state.session.role);
    const controls = document.createElement('section');
    controls.className = 'record-actions';
    if (actions.length) {
      controls.innerHTML = '<h3>Manage access</h3><div class="dialog-actions"></div>';
      dialog.append(controls);
    }
    for (const descriptor of actions) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'button'; button.textContent = descriptor.label;
      button.onclick = () => {
        const targetLabel = kind === 'invitations' ? item.email : kind === 'devices'
          ? `${item.username} · ${item.id.slice(0, 8)}` : item.username;
        dialog.close();
        showManagementAction(root, state.session, { ...descriptor, targetLabel }, item.id, refreshAfterManagement, trigger);
      };
      controls.lastElementChild.append(button);
    }
  }
  dialog.showModal();
}
async function signOut() {
  if (state.signingOut) return;
  const session = state.session;
  const generation = state.generation;
  state.signingOut = true; state.error = ''; render();
  try {
    await api('session', { method: 'DELETE', headers: { 'X-127v-admin-csrf': session.csrf } });
    if (generation === state.generation) clearSession();
  } catch (error) {
    if (generation !== state.generation) return;
    if (error.status === 401) { clearSession(); return; }
    state.signingOut = false; state.error = 'Sign-out was not confirmed. ' + message(error); render({ focus: 'signout' });
  }
}

workspace.innerHTML = '<main class="login-wrap"><section class="login" role="status"><h1>Connecting to your server…</h1><p class="muted">Checking your operator session.</p></section></main>';
try { setSession(await api('session')); }
catch (error) { state.error = error.status === 401 ? '' : message(error); login(); }
