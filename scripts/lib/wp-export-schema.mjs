// Contract for the WordPress export (GET /?rest_route=/newton/v1/export), checked by wp-sync.mjs.
//
// Versioning: the export may carry `schema_version` (a whole number). This site understands
// version 1; an export without the field is treated as version 1. When the WordPress plugin makes a
// breaking change it must bump the number, and the build stops with a clear message instead of
// publishing half-understood content. Adding new optional fields is NOT breaking: unknown fields
// are ignored (looseObject), so the plugin can be updated before the website.
//
// Each item is checked on its own: one broken post is skipped with a warning, the rest still publish.
// The rules mirror src/content.config.ts, so an item that passes here also passes the Astro build.
import { z } from 'astro/zod';

export const SUPPORTED_SCHEMA_VERSION = 1;

const id = z.union([z.number().int(), z.string().min(1)]);
const text = z.string().trim();
const vnDate = z.string().regex(/^\d{2}\/\d{2}\/\d{4}$/, 'expected DD/MM/YYYY');

// Authorisation lives in WordPress: only an item stamped with who approved it may be published.
const approval = {
  approved_by: z.string().trim().pipe(z.email('approved_by must be the approver\'s email')),
  approved_at: z.string().regex(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/, 'expected DD/MM/YYYY HH:mm').optional(),
};

export const itemSchemas = {
  news: z.looseObject({
    id, slug: z.string().optional(), title: text.min(1), date: text.min(1),
    summary: z.string().optional().nullable(), html: z.string().default(''),
    category: z.enum(['su-kien', 'hoc-tap', 'dinh-duong', 'tuyen-sinh']).optional(),
    cover: z.object({ url: z.url(), alt: z.string().optional().nullable() }).optional().nullable(),
    consent: z.boolean().optional(),
    ...approval,
  }),
  pages: z.looseObject({
    route: z.string().trim().transform((s) => s.replace(/^\/+|\/+$/g, ''))
      .pipe(z.string().regex(/^[a-z0-9-]+(\/[a-z0-9-]+)*$/, 'route must look like "gioi-thieu/giao-vien"')),
    title: text.min(3), description: z.string().optional().nullable(), modified: z.string().optional().nullable(),
    html: z.string().default(''),
    ...approval,
  }),
  notices: z.looseObject({
    id, slug: z.string().optional(), title: text.min(1), date: text.min(1),
    valid_until: z.string().optional().nullable(), summary: z.string().optional().nullable(), html: z.string().default(''),
    ...approval,
  }),
  menus: z.looseObject({
    id, week_start: vnDate,
    days: z.array(z.looseObject({
      date: vnDate, breakfast: z.string(), lunch: z.string(), afternoon: z.string(), snack: z.string().optional().nullable(),
    })).min(1),
    ...approval,
  }),
  plans: z.looseObject({
    id, kind: z.enum(['thang', 'tuan']), period: text.min(1), title: text.min(1),
    summary: z.string().optional().nullable(), file: z.string().optional().nullable(),
    ...approval,
  }),
  // Photos fill fixed slots; they carry no approval stamp of their own in the export.
  photos: z.looseObject({
    slot: z.string(), url: z.url(), alt: z.string().optional().nullable(), modified: z.string().optional().nullable(),
  }),
};

export const exportSchema = z.looseObject({
  schema_version: z.number().int().positive().optional(),
  home_url: z.string().optional().nullable(),
  site: z.record(z.string(), z.unknown()).optional().nullable(),
  ...Object.fromEntries(Object.keys(itemSchemas).map((k) => [k, z.array(z.unknown()).optional().nullable()])),
});

/** Human-readable one-liner for a zod error: "title: Required; approved_by: Invalid email". */
export const describeIssues = (error) => error.issues
  .slice(0, 3)
  .map((i) => `${i.path.join('.') || '(item)'}: ${i.message}`)
  .join('; ');

/** A short label for an item in warnings, without dumping its content. */
export const labelOf = (kind, raw) => {
  const r = raw && typeof raw === 'object' ? raw : {};
  return `${kind} ${r.id ?? r.route ?? r.slot ?? '?'}${r.title ? ` "${String(r.title).slice(0, 60)}"` : ''}`;
};
