#!/usr/bin/env node
// Packs the site's current APPROVED repo content into one file for WordPress:
//   wp-import/newton-noi-dung.json  ->  WordPress > Thông tin trường > Nhập nội dung
// Covers news, notices, weekly menus, pages (routes WordPress can edit) and school contact info.
// Photos are not included: repo photos stay as the default; a photo set in WordPress replaces its slot.
// Usage (from website/): npm run wp:bundle
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import yaml from 'js-yaml';

const ROOT = process.cwd();
const OUT = join(ROOT, 'wp-import', 'newton-noi-dung.json');
const approved = (d) => d && d.approved === true && typeof d.approved_by === 'string' && d.approved_by.trim() !== '';

function readMd(file) {
  const raw = readFileSync(file, 'utf8').replace(/^﻿/, '');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  return m ? { data: yaml.load(m[1]) || {}, body: m[2] } : { data: {}, body: raw };
}
const mdFiles = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('_')).map((f) => join(dir, f)) : []);
const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? '').slice(0, 10));
const vnToYmd = (s) => { const m = String(s).match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };

// --- small Markdown -> HTML (headings, paragraphs, lists, tables, bold/italic, links, html comments dropped)
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
function mdToHtml(md) {
  const lines = md.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n').split('\n');
  const out = []; let para = []; let list = null; let table = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter((r) => !/^\|?\s*:?-{2,}/.test(r)).map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim())));
    const [head, ...body] = rows;
    out.push(`<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
    table = null;
  };
  const flushAll = () => { flushPara(); flushList(); flushTable(); };
  for (const line of lines) {
    const t = line.trim();
    if (!t) { flushAll(); continue; }
    let m;
    if ((m = t.match(/^(#{1,6})\s+(.*)$/))) { flushAll(); const lv = Math.max(2, m[1].length); out.push(`<h${lv}>${inline(m[2])}</h${lv}>`); continue; }
    if (t.startsWith('|')) { flushPara(); flushList(); (table ??= []).push(t); continue; }
    if ((m = t.match(/^[-*]\s+(.*)$/))) { flushPara(); flushTable(); if (list?.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = t.match(/^\d+\.\s+(.*)$/))) { flushPara(); flushTable(); if (list?.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    flushList(); flushTable(); para.push(t);
  }
  flushAll();
  return out.join('\n');
}

const bundle = { format: 'newton-bundle-1', generated_at: new Date().toISOString(), news: [], notices: [], menus: [], pages: [], site: null };

for (const f of mdFiles(join(ROOT, 'src/content/news'))) {
  const { data, body } = readMd(f);
  if (!approved(data)) continue;
  bundle.news.push({ key: basename(f, '.md'), title: data.title, date: ymd(data.date), summary: data.summary ?? '',
    category: data.category ?? 'su-kien', html: mdToHtml(body) });
}
for (const f of mdFiles(join(ROOT, 'src/content/notices'))) {
  const { data, body } = readMd(f);
  if (!approved(data)) continue;
  bundle.notices.push({ key: basename(f, '.md'), title: data.title, date: ymd(data.date),
    valid_until: data.valid_until ? ymd(data.valid_until) : '', summary: data.summary ?? '', html: mdToHtml(body) });
}
for (const f of mdFiles(join(ROOT, 'src/content/pages'))) {
  const { data, body } = readMd(f);
  if (!approved(data)) continue;
  bundle.pages.push({ route: String(data.slug).replace(/^\/|\/$/g, ''), title: data.title, description: data.description ?? '', html: mdToHtml(body) });
}
const menuDir = join(ROOT, 'src/data/menus');
for (const f of existsSync(menuDir) ? readdirSync(menuDir).filter((x) => x.endsWith('.json')) : []) {
  const m = JSON.parse(readFileSync(join(menuDir, f), 'utf8'));
  if (!approved(m)) continue;
  const start = vnToYmd(m.week_start);
  const days = m.days.map((d) => {
    const diff = Math.round((Date.parse(vnToYmd(d.date)) - Date.parse(start)) / 86400000);
    return { weekday: diff, breakfast: d.breakfast ?? '', lunch: d.lunch ?? '', afternoon: d.afternoon ?? '', snack: d.snack ?? '' };
  }).filter((d) => d.weekday >= 0 && d.weekday <= 5);
  bundle.menus.push({ week_start: start, days });
}
const cfgFile = join(ROOT, 'src/data/site-config.json');
if (existsSync(cfgFile)) {
  const c = JSON.parse(readFileSync(cfgFile, 'utf8'));
  const real = (v) => (typeof v === 'string' && v.trim() && !v.includes('TODO-OWNER') ? v.trim() : '');
  bundle.site = {
    name: real(c.name), legal_name: real(c.legal_name), street: real(c.address?.street), ward: real(c.address?.ward),
    district: real(c.address?.district), city: real(c.address?.city),
    lat: c.address?.geo?.lat ? String(c.address.geo.lat) : '', lng: c.address?.geo?.lng ? String(c.address.geo.lng) : '',
    hotline: real(c.hotline), zalo: real(c.zalo), email: real(c.email), hours_start: real(c.hours?.start), hours_end: real(c.hours?.end),
    founded: real(c.founded), parent_organization: real(c.parent_organization),
    facebook: real(c.social?.facebook), instagram: real(c.social?.instagram), admissionsFormUrl: real(c.admissionsFormUrl),
  };
}

mkdirSync(join(ROOT, 'wp-import'), { recursive: true });
writeFileSync(OUT, JSON.stringify(bundle, null, 1));
console.log(`[wp-bundle] ${bundle.news.length} news, ${bundle.notices.length} notices, ${bundle.menus.length} menus, ${bundle.pages.length} pages -> ${OUT}`);
