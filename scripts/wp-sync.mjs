#!/usr/bin/env node
// Pull APPROVED content from the Newton WordPress (headless CMS, infra/wordpress) into
// gitignored files that the existing collections already read:
//   news    -> src/content/news/wp/*.md      (+ covers in src/content/news/wp/img/)
//   pages   -> src/content/pages/wp/*.md     notices -> src/content/notices/wp/*.md
//   menus   -> src/data/menus/wp/*.json      plans   -> src/data/plans/wp/*.json
//   photos  -> src/assets/photos-wp/<slot>.* (+ alt text in src/data/photos-wp.json)
//   contact -> src/data/site-config.wp.json  inline media -> public/wp-media/
// Runs automatically before `npm run build` (prebuild). Without WP_API_URL it only clears
// old output and exits 0, so the repo content alone still builds exactly as before.
// Env: WP_API_URL (e.g. https://cms.example.edu.vn), NEWTON_WP_TOKEN (shown in WP > Thông tin trường).
//      WP_SYNC_OPTIONAL=1 keeps building with repo content if WordPress cannot be reached.
//
// Hardening:
//  - Retries: brief WordPress/network hiccups are retried with backoff (lib/net.mjs) instead of failing the build.
//  - Parallel downloads: files are fetched a few at a time; the same file is downloaded only once.
//  - Schema versioning: the export is checked against lib/wp-export-schema.mjs. A newer, unknown
//    schema_version stops the build; one malformed item is skipped with a warning, the rest publish.
//  - Redaction: the token, emails and phone numbers are masked in every log line (lib/pii.mjs).
//  - Observability: a run summary (counts, skips, retries, timings) is printed and written to
//    .astro/wp-sync-report.json (local only, never deployed).
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fetchWithRetry, pool } from './lib/net.mjs';
import { redact } from './lib/pii.mjs';
import { SUPPORTED_SCHEMA_VERSION, exportSchema, itemSchemas, describeIssues, labelOf } from './lib/wp-export-schema.mjs';

const started = Date.now();
const ROOT = process.cwd();
if (existsSync(join(ROOT, '.env'))) {
  try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* malformed .env: ignore */ }
}
const API = (process.env.WP_API_URL || '').trim().replace(/\/+$/, '');
const TOKEN = (process.env.NEWTON_WP_TOKEN || '').trim();
const OPTIONAL = process.env.WP_SYNC_OPTIONAL === '1';
const MAX_BYTES = 25 * 1024 * 1024;
const CONCURRENCY = 6;
// Test knobs (scripts/test-wp-sync.mjs); the defaults suit a real WordPress.
const RETRY_BASE_MS = Number(process.env.WP_SYNC_RETRY_BASE_MS) || 1000;
const DOWNLOAD_TIMEOUT_MS = Number(process.env.WP_SYNC_DOWNLOAD_TIMEOUT_MS) || 60_000;

const OUT = {
  news: 'src/content/news/wp', pages: 'src/content/pages/wp', notices: 'src/content/notices/wp',
  menus: 'src/data/menus/wp', plans: 'src/data/plans/wp', photos: 'src/assets/photos-wp',
  photoAlt: 'src/data/photos-wp.json', site: 'src/data/site-config.wp.json',
  media: 'public/wp-media', planFiles: 'public/ke-hoach/wp',
};
const REPORT = '.astro/wp-sync-report.json';
const abs = (p) => join(ROOT, p);

const report = {
  started_at: new Date(started).toISOString(), finished_at: null, duration_ms: 0,
  outcome: 'running', schema_version: null,
  counts: { news: 0, pages: 0, notices: 0, menus: 0, plans: 0, photos: 0 },
  skipped: [], warnings: [],
  http: { export_ms: 0, downloads_ok: 0, downloads_failed: 0, bytes: 0, retries: 0 },
};
const clean = (m) => redact(m, [TOKEN]);
const log = (m) => console.log(`[wp-sync] ${clean(m)}`);
const warn = (m) => { const t = clean(m); report.warnings.push(t); console.warn(`[wp-sync] WARN: ${t}`); };
const skip = (what, why) => { const t = clean(`${what} skipped - ${why}`); report.skipped.push(t); console.warn(`[wp-sync] WARN: ${t}`); };
const onRetry = (url) => (attempt, reason, wait) => {
  report.http.retries++;
  console.warn(`[wp-sync] retry ${attempt} for ${clean(url)} in ${wait} ms (${clean(reason)})`);
};

function writeReport(outcome) {
  report.outcome = outcome;
  report.finished_at = new Date().toISOString();
  report.duration_ms = Date.now() - started;
  try { mkdirSync(dirname(abs(REPORT)), { recursive: true }); writeFileSync(abs(REPORT), JSON.stringify(report, null, 2)); } catch { /* report is best-effort */ }
}

function fail(msg) {
  if (OPTIONAL) {
    warn(`${msg} Continuing with repo content (WP_SYNC_OPTIONAL=1).`);
    writeReport('skipped-optional');
    process.exit(0);
  }
  console.error(`[wp-sync] FAIL: ${clean(msg)}`);
  console.error('[wp-sync] Fix it, or set WP_SYNC_OPTIONAL=1 to build without WordPress content.');
  writeReport('failed');
  process.exit(1);
}

// 1. Always start clean: content removed or unpublished in WordPress must disappear.
for (const p of Object.values(OUT)) rmSync(abs(p), { recursive: true, force: true });

if (!API) {
  log('WP_API_URL not set - building from repo content only.');
  writeReport('no-wordpress');
  process.exit(0);
}
if (!TOKEN) fail('NEWTON_WP_TOKEN is not set (copy it from WordPress > Thông tin trường).');

// 2. Fetch the export (rest_route works with or without pretty permalinks).
let raw;
{
  const url = `${API}/?rest_route=/newton/v1/export`;
  const t0 = Date.now();
  try {
    const res = await fetchWithRetry(url, { headers: { 'X-Newton-Token': TOKEN, Accept: 'application/json' } },
      { tries: 3, baseMs: RETRY_BASE_MS, timeoutMs: 30_000, onRetry: onRetry(url) });
    if (!res.ok) fail(`export returned HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (wrong NEWTON_WP_TOKEN?)' : ''}.`);
    raw = await res.json();
  } catch (e) {
    fail(`cannot reach ${API} (${e?.cause?.code || e.message}).`);
  }
  report.http.export_ms = Date.now() - t0;
}

// 3. Check the export's shape and version before touching anything.
const parsed = exportSchema.safeParse(raw);
if (!parsed.success) fail(`export is not in the expected format (${describeIssues(parsed.error)}).`);
const data = parsed.data;
const version = data.schema_version ?? 1;
report.schema_version = version;
if (data.schema_version === undefined) log('export has no schema_version; treating it as version 1.');
if (version > SUPPORTED_SCHEMA_VERSION) {
  fail(`WordPress sends export schema_version ${version}, but this website only understands up to ${SUPPORTED_SCHEMA_VERSION}. `
    + 'Update the website (scripts/lib/wp-export-schema.mjs) before publishing, so content is not mis-read.');
}

/** Valid items of one kind; invalid ones are skipped with the reason. */
function itemsOf(kind) {
  const out = [];
  for (const rawItem of data[kind] ?? []) {
    const r = itemSchemas[kind].safeParse(rawItem);
    if (r.success) out.push(r.data);
    else skip(labelOf(kind, rawItem), describeIssues(r.error));
  }
  return out;
}

// Uploads may be referenced by WP's own home URL (which can differ from WP_API_URL).
const origins = new Set([new URL(API).origin]);
try { if (data.home_url) origins.add(new URL(data.home_url).origin); } catch { /* ignore */ }
const isWpUpload = (u) => {
  try { const x = new URL(u); return origins.has(x.origin) && x.pathname.includes('/wp-content/uploads/'); } catch { return false; }
};

const write = (rel, text) => { mkdirSync(dirname(abs(rel)), { recursive: true }); writeFileSync(abs(rel), text); };
const fm = (obj) => Object.entries(obj)
  .filter(([, v]) => v !== undefined && v !== null && v !== '')
  .map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n');
const clip = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const safeName = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd')
  .replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'file';
// Alt text that is empty or just a file name ("IMG_0012.jpg") is not a description (verify-alt rejects it).
const realAlt = (s) => { const t = String(s ?? '').trim(); return t.length >= 3 && !/\.(jpe?g|png|webp|avif|gif|heic)$/i.test(t) ? t : ''; };
const approval = (e) => ({ approved: true, approved_by: e.approved_by, approved_at: e.approved_at, source: 'manual' });

// The same upload is often used by several posts: download each (url, destination) once.
const downloads = new Map();
function download(url, destRel) {
  const key = `${url} -> ${destRel}`;
  if (!downloads.has(key)) downloads.set(key, doDownload(url, destRel));
  return downloads.get(key);
}
async function doDownload(url, destRel) {
  if (!isWpUpload(url)) { warn(`skipped non-WordPress file ${url}`); return false; }
  try {
    const res = await fetchWithRetry(url, {}, { tries: 3, baseMs: RETRY_BASE_MS, timeoutMs: DOWNLOAD_TIMEOUT_MS, onRetry: onRetry(url) });
    if (!res.ok) { report.http.downloads_failed++; warn(`HTTP ${res.status} for ${url}`); return false; }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) { report.http.downloads_failed++; warn(`file too large (${buf.length} B): ${url}`); return false; }
    mkdirSync(dirname(abs(destRel)), { recursive: true });
    writeFileSync(abs(destRel), buf);
    report.http.downloads_ok++;
    report.http.bytes += buf.length;
    return true;
  } catch (e) {
    report.http.downloads_failed++;
    warn(`download failed ${url}: ${e?.name === 'TimeoutError' ? 'timed out' : (e?.cause?.code || e.message)}`);
    return false;
  }
}
const extOf = (url, fallback = '.jpg') => {
  const m = new URL(url).pathname.toLowerCase().match(/\.(jpe?g|png|webp|avif|gif|pdf|docx?|xlsx?|pptx?)$/);
  return m ? `.${m[1]}` : fallback;
};

// Rewrite WordPress upload links inside HTML to local copies under /wp-media/; drop srcset/sizes.
async function localiseHtml(html) {
  let out = String(html ?? '').replace(/\s(?:srcset|sizes)="[^"]*"/g, '');
  const urls = new Set();
  out.replace(/\s(?:src|href)="([^"]+)"/g, (_, u) => { if (isWpUpload(u)) urls.add(u); return _; });
  const local = await pool(urls, CONCURRENCY, async (u) => {
    const rel = new URL(u).pathname.replace(/^.*\/wp-content\/uploads\//, '').split('/').map(safeName).join('/');
    return (await download(u, `${OUT.media}/${rel}`)) ? [u, `/wp-media/${rel}`] : null;
  });
  for (const pair of local) if (pair) out = out.split(pair[0]).join(pair[1]);
  // Keep the HTML as ONE raw-HTML block for Markdown: no blank lines, no indented lines.
  return out.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

const count = report.counts;

// 4. News (WordPress Posts).
await pool(itemsOf('news'), CONCURRENCY, async (n) => {
  const name = `${n.id}-${safeName(n.slug || n.title)}`;
  let cover;
  if (n.cover?.url) {
    if (!n.consent) warn(`news "${n.title}": cover skipped - photo consent box not ticked.`);
    else {
      const rel = `img/${name}${extOf(n.cover.url)}`;
      if (await download(n.cover.url, `${OUT.news}/${rel}`)) cover = `./${rel}`;
    }
  }
  const head = fm({
    title: clip(n.title, 120), date: n.date, summary: clip(n.summary, 200), category: n.category,
    cover, cover_alt: cover ? (realAlt(n.cover.alt) || clip(n.title, 120)) : undefined, photos_consent_checked: !!cover,
    lang: 'vi', ...approval(n),
  });
  write(`${OUT.news}/${name}.md`, `---\n${head}\n---\n\n${await localiseHtml(n.html)}\n`);
  count.news++;
});

// 5. Text pages (WordPress Pages with a "Hiện tại trang" route).
await pool(itemsOf('pages'), CONCURRENCY, async (p) => {
  const head = fm({ slug: p.route, title: clip(p.title, 120), description: clip(p.description, 160), synced_at: p.modified, ...approval(p) });
  write(`${OUT.pages}/${safeName(p.route.replace(/\//g, '--'))}.md`, `---\n${head}\n---\n\n${await localiseHtml(p.html)}\n`);
  count.pages++;
});

// 6. Notices.
await pool(itemsOf('notices'), CONCURRENCY, async (n) => {
  const head = fm({
    title: clip(n.title, 120), date: n.date, valid_until: n.valid_until || undefined,
    summary: clip(n.summary, 200), lang: 'vi', ...approval(n),
  });
  write(`${OUT.notices}/${n.id}-${safeName(n.slug || n.title)}.md`, `---\n${head}\n---\n\n${await localiseHtml(n.html)}\n`);
  count.notices++;
});

// 7. Weekly menus (max 6 days per schema).
for (const m of itemsOf('menus')) {
  const days = m.days.slice(0, 6).map(({ snack, ...d }) => (snack ? { ...d, snack } : d));
  write(`${OUT.menus}/menu-${m.id}.json`, JSON.stringify({ week_start: m.week_start, days, ...approval(m) }, null, 2));
  count.menus++;
}

// 8. Education plans (attached file copied under /ke-hoach/wp/).
await pool(itemsOf('plans'), CONCURRENCY, async (p) => {
  let file;
  if (p.file && isWpUpload(p.file)) {
    const name = `${p.id}-${safeName(new URL(p.file).pathname.split('/').pop() || 'tai-lieu')}`;
    if (await download(p.file, `${OUT.planFiles}/${name}`)) file = `/ke-hoach/wp/${name}`;
  }
  const rec = { kind: p.kind, period: p.period, title: p.title, summary: p.summary || '', file, ...approval(p) };
  write(`${OUT.plans}/plan-${p.id}.json`, JSON.stringify(rec, null, 2));
  count.plans++;
});

// 9. Photo slots: newest published photo per slot wins.
const alt = {};
const bySlot = new Map();
for (const ph of itemsOf('photos')) {
  const prev = bySlot.get(ph.slot);
  if (!prev || String(ph.modified ?? '') > String(prev.modified ?? '')) bySlot.set(ph.slot, ph);
}
await pool(bySlot, CONCURRENCY, async ([slot, ph]) => {
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(slot)) { skip(`photo slot "${slot}"`, 'invalid name'); return; }
  if (!realAlt(ph.alt)) { skip(`photo for "${slot}"`, '"Mô tả ảnh" is missing or just a file name'); return; }
  const ext = extOf(ph.url);
  if (!/^\.(jpe?g|png|webp|avif)$/.test(ext)) { skip(`photo for "${slot}"`, `unsupported type ${ext}`); return; }
  if (await download(ph.url, `${OUT.photos}/${slot}${ext}`)) { alt[slot] = ph.alt.trim(); count.photos++; }
});
if (Object.keys(alt).length) write(OUT.photoAlt, JSON.stringify({ alt }, null, 2));

// 10. Contact info: only non-empty values (the site merges them over site-config.json).
const prune = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, prune(x)]).filter(([, x]) => x !== undefined));
    return Object.keys(o).length ? o : undefined;
  }
  return v === '' || v === null || v === undefined ? undefined : v;
};
const site = prune(data.site ?? {});
if (site) write(OUT.site, JSON.stringify(site, null, 2));

writeReport(report.skipped.length || report.http.downloads_failed ? 'ok-with-warnings' : 'ok');
const h = report.http;
log(`synced from ${API} in ${report.duration_ms} ms (schema v${version}): `
  + `${Object.entries(count).map(([k, v]) => `${v} ${k}`).join(', ')}${site ? ', contact info' : ''}; `
  + `${h.downloads_ok} files (${(h.bytes / 1048576).toFixed(1)} MB)`
  + `${h.downloads_failed ? `, ${h.downloads_failed} failed` : ''}${h.retries ? `, ${h.retries} retries` : ''}`
  + `${report.skipped.length ? `, ${report.skipped.length} item(s) skipped` : ''}. Report: ${REPORT}`);
