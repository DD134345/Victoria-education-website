#!/usr/bin/env node
// PII gate. Run after `astro build` (part of `npm run build` and `npm run verify`).
// Fails if a phone number, email address or citizen ID number appears in the visible text of
// the built site, unless it is the school's own published contact. This catches, for example,
// a parent's phone number pasted into a WordPress post, or a template change that starts showing
// the approver's email (approved_by). Cloudflare keeps the previous deploy live when a build fails,
// so the fix is: remove the number from the post, or, if it really is meant to be public
// (another campus hotline), add it to src/data/pii-allowlist.json.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { findPii, normalisePhone, redact } from './lib/pii.mjs';

const DIST = join(process.cwd(), 'dist');
if (!existsSync(DIST)) { console.error('[verify-pii] dist/ not found. Run `astro build` first.'); process.exit(1); }

// Allowed = the school's own contact details (repo + WordPress overlay) + the explicit allowlist.
const readJson = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {});
const allowed = new Set();
const collect = (v) => {
  if (typeof v === 'string') for (const h of findPii(v)) allowed.add(h.key);
  else if (v && typeof v === 'object') Object.values(v).forEach(collect);
};
collect(readJson('src/data/site-config.json'));
collect(readJson('src/data/site-config.wp.json'));
const extra = readJson('src/data/pii-allowlist.json');
for (const p of extra.phones ?? []) allowed.add(normalisePhone(p));
for (const e of extra.emails ?? []) allowed.add(String(e).toLowerCase());

// Visible text only: drop inline SVG (path coordinates look like phone numbers), styles and
// scripts other than JSON-LD (which is published data and is scanned).
const textOf = (html) => html
  .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<script(?![^>]*application\/ld\+json)[\s\S]*?<\/script>/gi, ' ')
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/\s(?:href)="(?:tel|mailto):[^"]*"/gi, ' ') // link targets mirror visible text, already scanned
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;|&#160;/g, ' ')
  .replace(/&#43;|&plus;/g, '+')
  .replace(/&#64;|&commat;/g, '@');

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const files = walk(DIST).filter((f) => /\.(html|xml|txt|json)$/i.test(f));
const leaks = new Map(); // key -> { kind, files:Set }
for (const f of files) {
  const raw = readFileSync(f, 'utf8');
  const text = f.endsWith('.json') ? raw : textOf(raw);
  for (const h of findPii(text)) {
    if (allowed.has(h.key)) continue;
    if (!leaks.has(h.key)) leaks.set(h.key, { kind: h.kind, raw: h.raw, files: new Set() });
    leaks.get(h.key).files.add(relative(process.cwd(), f));
  }
}

if (leaks.size) {
  console.error(`[verify-pii] FAIL: ${leaks.size} phone number(s) / email(s) / ID number(s) in the built site that are not the school's own contact:`);
  for (const { kind, raw, files: where } of leaks.values()) {
    const list = [...where];
    console.error(`  ${kind} ${redact(raw)} in ${list.slice(0, 3).join(', ')}${list.length > 3 ? ` (+${list.length - 3} more)` : ''}`);
  }
  console.error('  Remove it from the content (WordPress post or src/content), or, if it is meant to be public,');
  console.error('  add it to src/data/pii-allowlist.json ({ "phones": [...], "emails": [...] }).');
  process.exit(1);
}
console.log(`[verify-pii] OK - no personal phone numbers, emails or ID numbers in ${files.length} built files.`);
