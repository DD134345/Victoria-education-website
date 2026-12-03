// Owner facts = src/data/site-config.json, overlaid with the values staff filled in
// WordPress > "Thông tin trường" (src/data/site-config.wp.json, written by scripts/wp-sync.mjs,
// gitignored, absent when WordPress is not used). Empty WordPress fields never override.
import base from '../data/site-config.json';

const wpFiles = import.meta.glob<{ default: Record<string, unknown> }>('../data/site-config.wp.json', { eager: true });
const wp: Record<string, unknown> = Object.values(wpFiles)[0]?.default ?? {};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function overlay(a: unknown, b: unknown): unknown {
  if (isObj(a) && isObj(b)) {
    const out: Record<string, unknown> = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = overlay(a[k], v);
    return out;
  }
  return b === undefined || b === null || b === '' ? a : b;
}

export type SiteConfig = typeof base & { admissionsFormUrl?: string };
export const siteConfig = overlay(base, wp) as SiteConfig;
