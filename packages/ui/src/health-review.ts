import type { HealthFinding } from './product-features.mjs';

export const categories = ['All issues', 'Short', 'Predictable', 'Reused', 'Breached'] as const;
export type Category = typeof categories[number];
export type ReviewOrder = 'priority' | 'title';

const issuePrefixes = {
  Short: 'Short',
  Predictable: 'Common',
  Reused: 'Reused',
  Breached: 'Found',
};

type Account = {
  first: HealthFinding;
  fields: HealthFinding[];
  priority: number;
  issueCount: number;
};

export function matchesCategory(finding: HealthFinding, category: Category) {
  return category === 'All issues' ||
    finding.issues.some(issue => issue.startsWith(issuePrefixes[category]));
}

function priorityOf(field: HealthFinding) {
  if (matchesCategory(field, 'Breached')) return 3;
  if (matchesCategory(field, 'Reused')) return 2;
  if (matchesCategory(field, 'Predictable')) return 1;
  return 0;
}

// Operate only on the scanner's redacted output. An account is identified
// by both IDs, even when its name or item ID is shared by another vault.
export function reviewFindings(
  findings: HealthFinding[],
  options: { query: string; vault: string; category: Category; order: ReviewOrder },
) {
  const terms = options.query.trim().toLowerCase().split(/\s+/);
  const accounts = new Map<string, Account>();
  const counts = new Map<Category, number>(categories.map(category => [category, 0]));
  let affectedFields = 0;
  for (const field of findings) {
    if (options.vault && field.vaultId !== options.vault) continue;
    const text = [field.title, field.website].join(' ').toLowerCase();
    if (!terms.every(term => text.includes(term))) continue;
    for (const category of categories) {
      if (matchesCategory(field, category)) counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    if (!matchesCategory(field, options.category)) continue;
    const key = JSON.stringify([field.vaultId, field.itemId]);
    const account = accounts.get(key) ?? { first: field, fields: [], priority: 0, issueCount: 0 };
    account.fields.push(field);
    account.priority = Math.max(account.priority, priorityOf(field));
    account.issueCount += field.issues.length;
    accounts.set(key, account);
    affectedFields++;
  }
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const rows = [...accounts.values()].sort((a, b) =>
    (options.order === 'priority' ? b.priority - a.priority || b.issueCount - a.issueCount : 0) ||
    collator.compare(a.first.title, b.first.title));
  return { rows, affectedFields, counts };
}
