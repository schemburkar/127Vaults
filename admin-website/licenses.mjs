import { adminReady, adminFetch } from './admin-shell.mjs';
import { compareRequestTimes, followUpFilter, hasInstallationEvidence, loadRequests, requestTime, subscriptionInstallation } from './request-data.mjs';
import { createDataView, identity, badge, actionButton, el } from './workspace-ui.mjs';
import { requestDrawer } from './request-drawer.mjs';

const host = document.getElementById('inbox');
const grid = createDataView(host, {
  title: 'Licenses',
  searchLabel: 'Search licenses by customer or installation ID',
  searchText: row => [row.email, row.contactName, row.installationId, row.retiredInstallationId, row.plan,
    ...(row.retiredInstallations ?? []).map(binding => binding.installationId)].join(' '),
  followUp: followUpFilter('licenses'),
  views: [
    { id: 'all', label: 'All license records', test: () => true },
    { id: 'current', label: 'Current', test: row => subscriptionInstallation(row).kind === 'current' },
    { id: 'expired', label: 'Expired', test: row => subscriptionInstallation(row).kind === 'expired' },
  ],
  columns: [
    { key: 'email', label: 'Customer', render: row => identity(row.contactName || row.email, row.contactName ? row.email : 'Self-hosted installation') },
    { key: 'state', label: 'License status', value: row => subscriptionInstallation(row).license, render: row => {
      const status = subscriptionInstallation(row); return badge(status.license, status.tone);
    } },
    { key: 'plan', label: 'Plan', render: row => badge(row.plan) },
    { key: 'maxUsers', label: 'User limit' },
    { key: 'installationId', label: 'Current binding', render: row => {
      if (typeof row.installationId !== 'string' || !row.installationId) return 'Unavailable';
      const code = el('code', row.installationId.slice(0, 8) + '…' + row.installationId.slice(-6));
      code.title = row.installationId;
      return code;
    } },
    { key: 'expiresAt', label: 'License expiry', compare: (a, b, direction) => compareRequestTimes(a.expiresAt, b.expiresAt, direction),
      render: row => requestTime(row.expiresAt, { dateOnly: true }) },
  ],
  toolbarActions: [actionButton('Refresh', refresh)],
  onOpen: requestDrawer(refresh),
  empty: 'No recorded license bindings. Use Access requests or Subscriptions to review customers awaiting activation.',
});

async function refresh() {
  try {
    const data = await loadRequests(adminFetch);
    grid.setRows(data.requests.filter(hasInstallationEvidence));
  } catch (error) { host.prepend(el('p', error.message, 'workspace-error')); }
}
adminReady.then(ready => { if (ready) return refresh(); });
