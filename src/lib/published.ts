import { getCollection, type CollectionKey } from 'astro:content';

export function isPublished(d: { approved?: boolean; approved_by?: string }): boolean {
  return d.approved === true && typeof d.approved_by === 'string' && d.approved_by.trim() !== '';
}

// When WordPress (entries under wp/, written by scripts/wp-sync.mjs) and a repo file describe the
// same thing, the WordPress entry wins, so staff edits replace the repo version instead of doubling it.
const SAME_THING: Partial<Record<CollectionKey, (d: Record<string, unknown>) => string>> = {
  pages: (d) => String(d.slug ?? '').replace(/^\/|\/$/g, ''),
  menus: (d) => String(d.week_start ?? ''),
  plans: (d) => `${d.kind}|${d.period}`,
};

const WP_ONLY = new Set<CollectionKey>(['news', 'notices']);

export async function getPublished<C extends CollectionKey>(name: C) {
  let all = await getCollection(name, ({ data }) => isPublished(data as any));
  // Once WordPress is connected (any wp/ entry), it is the only source for news and notices, so an
  // item renamed or deleted by staff in WordPress does not reappear from the repo copy. If WordPress
  // is unreachable (WP_SYNC_OPTIONAL=1), there are no wp/ entries and the repo copies are the fallback.
  if (WP_ONLY.has(name) && all.some((e) => e.id.startsWith('wp/'))) all = all.filter((e) => e.id.startsWith('wp/'));
  const keyOf = SAME_THING[name];
  if (!keyOf) return all;
  const pick = new Map<string, (typeof all)[number]>();
  for (const e of all) {
    const k = keyOf(e.data as Record<string, unknown>);
    const cur = pick.get(k);
    if (!cur || (e.id.startsWith('wp/') && !cur.id.startsWith('wp/'))) pick.set(k, e);
  }
  return all.filter((e) => pick.get(keyOf(e.data as Record<string, unknown>)) === e);
}
