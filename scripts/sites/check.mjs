import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repository } from './assets.mjs';

const checks = [
  ['--check', 'scripts/sites/user-experience-browser.mjs'],
  ['--test', 'public-website/support-safety.test.mjs'],
  ['--check', 'public-website/faq.mjs'], ['--check', 'public-website/build-pages.mjs'],
  ['--check', 'admin-website/request-data.mjs'], ['--check', 'admin-website/access-admin.mjs'],
  ['--test','--test-name-pattern','real workerd enforces','apps/public-intake/test/cloudflare-worker.test.mjs'],
  ['--check','packages/browser-auth/site-pqc-client.mjs'],['--check','apps/public-intake/cloudflare/admin-auth.mjs'],['--check','apps/server/src/privileged-channel.mjs'],['--check','apps/public-intake/cloudflare/site-pqc.mjs'],['--check','apps/public-intake/cloudflare/cloud-admin.mjs'],
  ['--check', 'scripts/sites/local.mjs'], ['--check', 'scripts/sites/admin-onboarding-browser.mjs'], ['--check', 'scripts/sites/assets.mjs'],
  ['--check', 'admin-website/workspace-ui.mjs'], ['--check', 'admin-website/request-drawer.mjs'], ['--check', 'admin-website/cloud-tenants.mjs'], ['--check', 'scripts/sites/admin-review.mjs'], ['--check', 'admin-website/admin-shell.mjs'], ['--check', 'admin-website/customer-mail.mjs'], ['--check', 'admin-website/licenses.mjs'], ['--check', 'admin-website/access-admin.mjs'], ['--check', 'admin-website/access-desk.mjs'], ['--check', 'admin-website/request-data.mjs'], ['--check', 'admin-website/invitation-status.mjs'], ['--check', 'admin-website/billing-actions.mjs'], ['--check', 'admin-website/billing-admin.mjs'], ['--check', 'admin-website/releases.mjs'],
  ['--check', 'customer-website/join.mjs'], ['--check', 'customer-website/trial.mjs'], ['--check', 'customer-website/billing.mjs'],
  ['--check', 'customer-website/manage-shell.mjs'], ['--check', 'customer-website/manage-state.mjs'], ['--check', 'scripts/sites/manage-review.mjs'],
  ['--check', 'customer-website/portal.mjs'], ['--check', 'customer-website/portal-client.mjs'],
  ['--check', 'customer-website/passkeys.mjs'], ['--check', 'apps/public-intake/cloudflare/customer-passkeys.mjs'],
  ['--check', 'apps/public-intake/cloudflare/customer-portal.mjs'],
  ['--check', 'apps/public-intake/cloudflare/public-site.mjs'], ['--check', 'apps/public-intake/cloudflare/intake-only.mjs'],
  ['--test','apps/public-intake/test/admin-pqc.test.mjs','apps/server/test/privileged-channel.test.mjs','apps/public-intake/test/site-pqc.test.mjs','apps/public-intake/test/cloud-admin.test.mjs','scripts/sites/pqc-assets.test.mjs','scripts/sites/pqc-local-migration.test.mjs','apps/web/test/pqc-trust.test.mjs', 'scripts/sites/manage-state.test.mjs', 'scripts/sites/manage-review.test.mjs', 'scripts/sites/local.test.mjs', 'scripts/sites/workspace-ui.test.mjs', 'scripts/sites/invitation-status.test.mjs', 'scripts/sites/billing-actions.test.mjs', 'scripts/sites/request-data.test.mjs', 'apps/public-intake/test/admin-request-data.test.mjs', 'public-website/setup-guide.test.mjs', 'scripts/sites/portal.test.mjs', 'scripts/sites/manual-mail.test.mjs', 'scripts/sites/customer-email.test.mjs', 'scripts/sites/intake-protection.test.mjs', 'customer-website/trial-navigation.test.mjs', 'customer-website/passkeys.test.mjs', 'apps/public-intake/test/passkey-policy.test.mjs', 'apps/public-intake/test/operator-session.test.mjs'],
];
const receipt = { schemaVersion: 1, startedAt: new Date().toISOString(), sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8', windowsHide: true }).trim(), checks: [] };
for (const args of checks) {
  const exitCode = await new Promise((done, reject) => {
    const process = spawn(globalThis.process.execPath, args, { cwd: repository, stdio: 'inherit', windowsHide: true });
    process.on('error', reject); process.on('exit', code => done(code ?? 1));
  });
  receipt.checks.push({ args, exitCode }); if (exitCode !== 0) break;
}
receipt.finishedAt = new Date().toISOString(); receipt.passed = receipt.checks.length === checks.length && receipt.checks.every(v => v.exitCode === 0);
const directory = join(repository, '.tools', 'site-checks'); await mkdir(directory, { recursive: true });
await writeFile(join(directory, 'verification.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(`Site separation verification ${receipt.passed ? 'passed' : 'failed'}. Receipt: ${join(directory, 'verification.json')}`);
if (!receipt.passed) process.exitCode = 1;
