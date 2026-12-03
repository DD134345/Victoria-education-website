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
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = process.cwd();
if (existsSync(join(ROOT, '.env'))) {
  try { process.loadEnvFile(join(ROOT, '.env')); } catch { /* malformed .env: ignore */ }
}
const API = (process.env.WP_API_URL || '').trim().replace(/\/+$/, '');
const TOKEN = (process.env.NEWTON_WP_TOKEN || '').trim();
const OPTIONAL = process.env.WP_SYNC_OPTIONAL === '1';
const MAX_BYTES = 25 * 1024 * 1024;

const OUT = {
  news: 'src/content/news/wp', pages: 'src/content/pages/wp', notices: 'src/content/notices/wp',
  menus: 'src/data/menus/wp', plans: 'src/data/plans/wp', photos: 'src/assets/photos-wp',
  photoAlt: 'src/data/photos-wp.json', site: 'src/data/site-config.wp.json',
  media: 'public/wp-media', planFiles: 'public/ke-hoach/wp',
};
const abs = (p) => join(ROOT, p);
const log = (m) => console.log(`[wp-sync] ${m}`);
const warn = (m) => console.warn(`[wp-sync] WARN: ${m}`);

// 1. Always start clean: content removed or unpublished in WordPress must disappear.
for (const p of Object.values(OUT)) rmSync(abs(p), { recursive: true, force: true });

if (!API) {
  log('WP_API_URL not set - building from repo content only.');
  process.exit(0);
}
if (!TOKEN) fail('NEWTON_WP_TOKEN is not set (copy it from WordPress > Thông tin trường).');

function fail(msg) {
  if (OPTIONAL) { warn(`${msg} Continuing with repo content (WP_SYNC_OPTIONAL=1).`); process.exit(0); }
  console.error(`[wp-sync] FAIL: ${msg}`);
  console.error('[wp-sync] Fix it, or set WP_SYNC_OPTIONAL=1 to build without WordPress content.');
  process.exit(1);
}

// 2. Fetch the export (rest_route works with or without pretty permalinks).
let data;
try {
  const res = await fetch(`${API}/?rest_route=/newton/v1/export`, {
    headers: { 'X-Newton-Token': TOKEN, Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) fail(`export returned HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (wrong NEWTON_WP_TOKEN?)' : ''}.`);
  data = await res.json();
} catch (e) {
  fail(`cannot reach ${API} (${e.message}).`);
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
const safeName = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
  .replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'file';
// Alt text that is empty or just a file name ("IMG_0012.jpg") is not a description (verify-alt rejects it).
const realAlt = (s) => { const t = String(s ?? '').trim(); return t.length >= 3 && !/\.(jpe?g|png|webp|avif|gif|heic)$/i.test(t) ? t : ''; };
const approval = (e) => ({ approved: true, approved_by: e.approved_by, approved_at: e.approved_at, source: 'manual' });

async function download(url, destRel) {
  if (!isWpUpload(url)) { warn(`skipped non-WordPress file ${url}`); return false; }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) { warn(`HTTP ${res.status} for ${url}`); return false; }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) { warn(`file too large (${buf.length} B): ${url}`); return false; }
    mkdirSync(dirname(abs(destRel)), { recursive: true });
    writeFileSync(abs(destRel), buf);
    return true;
  } catch (e) { warn(`download failed ${url}: ${e.message}`); return false; }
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
  for (const u of urls) {
    const rel = new URL(u).pathname.replace(/^.*\/wp-content\/uploads\//, '').split('/').map(safeName).join('/');
    if (await download(u, `${OUT.media}/${rel}`)) out = out.split(u).join(`/wp-media/${rel}`);
  }
  // Keep the HTML as ONE raw-HTML block for Markdown: no blank lines, no indented lines.
  return out.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

const count = { news: 0, pages: 0, notices: 0, menus: 0, plans: 0, photos: 0 };

// 3. News (WordPress Posts).
for (const n of data.news ?? []) {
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
}

// 4. Text pages (WordPress Pages with a "Hiện tại trang" route).
for (const p of data.pages ?? []) {
  const title = clip(p.title, 120);
  if (title.length < 3) { warn(`page for /${p.route}/ skipped - title shorter than 3 characters.`); continue; }
  const head = fm({ slug: p.route, title, description: clip(p.description, 160), synced_at: p.modified, ...approval(p) });
  write(`${OUT.pages}/${safeName(p.route.replace(/\//g, '--'))}.md`, `---\n${head}\n---\n\n${await localiseHtml(p.html)}\n`);
  count.pages++;
}

// 5. Notices.
for (const n of data.notices ?? []) {
  const head = fm({
    title: clip(n.title, 120), date: n.date, valid_until: n.valid_until || undefined,
    summary: clip(n.summary, 200), lang: 'vi', ...approval(n),
  });
  write(`${OUT.notices}/${n.id}-${safeName(n.slug || n.title)}.md`, `---\n${head}\n---\n\n${await localiseHtml(n.html)}\n`);
  count.notices++;
}

// 6. Weekly menus (max 6 days per schema).
for (const m of data.menus ?? []) {
  const days = (m.days ?? []).slice(0, 6);
  if (!days.length) continue;
  write(`${OUT.menus}/menu-${m.id}.json`, JSON.stringify({ week_start: m.week_start, days, ...approval(m) }, null, 2));
  count.menus++;
}

// 7. Education plans (attached file copied under /ke-hoach/wp/).
for (const p of data.plans ?? []) {
  let file;
  if (p.file && isWpUpload(p.file)) {
    const name = `${p.id}-${safeName(new URL(p.file).pathname.split('/').pop() || 'tai-lieu')}`;
    if (await download(p.file, `${OUT.planFiles}/${name}`)) file = `/ke-hoach/wp/${name}`;
  }
  const rec = { kind: p.kind, period: p.period, title: p.title, summary: p.summary || '', file, ...approval(p) };
  if (!rec.period || !rec.title) { warn(`plan ${p.id} skipped - missing period or title.`); continue; }
  write(`${OUT.plans}/plan-${p.id}.json`, JSON.stringify(rec, null, 2));
  count.plans++;
}

// 8. Photo slots: newest published photo per slot wins.
const alt = {};
const bySlot = new Map();
for (const ph of data.photos ?? []) {
  const prev = bySlot.get(ph.slot);
  if (!prev || ph.modified > prev.modified) bySlot.set(ph.slot, ph);
}
for (const [slot, ph] of bySlot) {
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(slot)) { warn(`photo slot "${slot}" skipped - invalid name.`); continue; }
  if (!realAlt(ph.alt)) { warn(`photo for "${slot}" skipped - "Mô tả ảnh" is missing or just a file name.`); continue; }
  const ext = extOf(ph.url);
  if (!/^\.(jpe?g|png|webp|avif)$/.test(ext)) { warn(`photo for "${slot}" skipped - unsupported type ${ext}.`); continue; }
  if (await download(ph.url, `${OUT.photos}/${slot}${ext}`)) { alt[slot] = ph.alt.trim(); count.photos++; }
}
if (Object.keys(alt).length) write(OUT.photoAlt, JSON.stringify({ alt }, null, 2));

// 9. Contact info: only non-empty values (the site merges them over site-config.json).
const prune = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, prune(x)]).filter(([, x]) => x !== undefined));
    return Object.keys(o).length ? o : undefined;
  }
  return v === '' || v === null || v === undefined ? undefined : v;
};
const site = prune(data.site ?? {});
if (site) write(OUT.site, JSON.stringify(site, null, 2));

log(`synced from ${API}: ${Object.entries(count).map(([k, v]) => `${v} ${k}`).join(', ')}${site ? ', contact info' : ''}.`);
