#!/usr/bin/env node
// Post-build: when PUBLIC_MONITOR_URL is set, allow the 404 page's broken-link
// beacon to reach the monitor by adding its origin to connect-src in dist/_headers.
// No-op otherwise, so the default CSP stays as strict as before.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const raw = process.env.PUBLIC_MONITOR_URL ?? '';
const file = 'dist/_headers';
if (!raw) process.exit(0);
if (!raw.startsWith('https://')) {
  console.error('[inject-csp] PUBLIC_MONITOR_URL must start with https:// ; beacon stays blocked by CSP.');
  process.exit(0);
}
if (!existsSync(file)) { console.error('[inject-csp] dist/_headers missing'); process.exit(1); }
const origin = new URL(raw).origin;
const src = readFileSync(file, 'utf8');
if (src.includes(origin)) process.exit(0);
const out = src.replace(/connect-src ([^;]*);/, (_m, list) => `connect-src ${list} ${origin};`);
if (out === src) { console.error('[inject-csp] connect-src not found in _headers'); process.exit(1); }
writeFileSync(file, out);
console.log(`[inject-csp] connect-src now allows ${origin}`);
