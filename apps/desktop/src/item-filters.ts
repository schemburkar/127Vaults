export type SearchMode = "any" | "title" | "host" | "vault";
export type ReviewMode = "all" | "repeated" | "missing";
export type ItemOrder = "title" | "website" | "favorites";
export type ItemFilters = {
  search: SearchMode;
  review: ReviewMode;
  order: ItemOrder;
};

export const defaultFilters: ItemFilters = { search: "any", review: "all", order: "title" };

type IndexEntry = {
  title: string;
  website: string;
  vaultId?: string;
  itemType?: string;
  favorite?: boolean;
};

const normalize = (value: string) => value.trim().toLowerCase();

export function websiteHost(website: string): string {
  if (!website || website.length > 4096) return "";
  const value = website.trim();
  if (!value || /[\s\\]/u.test(value) || value.startsWith("//")) return "";
  try {
    const url = new URL(value.includes("://") ? value : "https://" + value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.hostname.includes("*")) return "";
    return url.hostname;
  } catch {
    return "";
  }
}

export function filterIndex<T extends IndexEntry>(
  items: T[],
  vaultNames: Map<string, string>,
  query: string,
  filters: ItemFilters,
  typeFilter: string,
  favoritesOnly: boolean,
): T[] {
  const words = normalize(query).split(/\s+/);
  const host = filters.search === "host" ? websiteHost(query) : "";
  const titleCounts = new Map<string, number>();
  const matches = items.filter(item => {
    if (favoritesOnly && !item.favorite) return false;
    if (typeFilter !== "all" && item.itemType !== typeFilter) return false;
    if (filters.review === "missing" && (item.itemType !== "login" || item.website.trim())) return false;
    const title = normalize(item.title);
    if (filters.search === "host") {
      if (query.trim() && (!host || websiteHost(item.website) !== host)) return false;
    } else {
      const text = filters.search === "vault" ? normalize(vaultNames.get(item.vaultId ?? "") ?? "")
        : filters.search === "title" ? title : title + " " + normalize(item.website);
      if (!words.every(word => text.includes(word))) return false;
    }
    if (filters.review === "repeated" && title) titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    return true;
  });

  const result = filters.review === "repeated"
    ? matches.filter(item => (titleCounts.get(normalize(item.title)) ?? 0) > 1)
    : matches;
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  return result.sort((a, b) =>
    (filters.order === "favorites" ? Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) : 0) ||
    collator.compare(a.title, b.title) || collator.compare(a.website, b.website));
}

export function websiteGroups<T extends IndexEntry>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = websiteHost(item.website);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].sort(([a], [b]) => a && b ? a.localeCompare(b) : Number(!a) - Number(!b))
    .map(([key, entries]) => ({ key, label: key || "No recognized website", items: entries }));
}
