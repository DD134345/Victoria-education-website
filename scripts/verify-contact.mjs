#!/usr/bin/env node
// Checklist item 19 (real contact address). Warns, never fails: lists every
// site-config.json field still holding TODO-OWNER so it is not forgotten.
import { existsSync, readFileSync } from 'node:fs';

// Same overlay as src/lib/site-config.ts: WordPress "Thông tin trường" values win when non-empty.
const overlay = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(b)
  ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, overlay(a[k], b[k])]))
  : (b === undefined || b === null || b === '' ? a : b));
const wpFile = 'src/data/site-config.wp.json';
const cfg = overlay(JSON.parse(readFileSync('src/data/site-config.json', 'utf8')),
  existsSync(wpFile) ? JSON.parse(readFileSync(wpFile, 'utf8')) : {});
const todo = [];
const scan = (v, path) => {
  if (typeof v === 'string' && v.includes('TODO-OWNER')) todo.push(path);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) scan(x, path ? `${path}.${k}` : k);
};
scan(cfg, '');
const geo = cfg.address?.geo;
if (geo && geo.lat === 0 && geo.lng === 0) todo.push('address.geo (0,0)');
if (todo.length) {
  console.warn(`[verify-contact] WARN: ${todo.length} contact field(s) still placeholder in src/data/site-config.json:`);
  console.warn('  ' + todo.join(', '));
  console.warn('  The footer, contact page and JSON-LD hide these until real values are filled in.');
} else {
  console.log('[verify-contact] OK - all contact fields are real.');
}
