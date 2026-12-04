#!/usr/bin/env node
// Failure-injection tests for the WordPress sync ("chaos testing", small scale).
// A fake WordPress runs on localhost and misbehaves on purpose: it answers 503 before recovering,
// hangs on a download, sends a broken item, a future schema version, or rejects the token.
// Each test runs the real scripts/wp-sync.mjs in a throwaway folder and checks what it did.
// Run: npm run test:wp-sync   (no network, no WordPress needed; about 5 seconds)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPii, redact } from './lib/pii.mjs';
import { pool } from './lib/net.mjs';

const SYNC = join(dirname(fileURLToPath(import.meta.url)), 'wp-sync.mjs');
const TOKEN = 'test-token-0123456789';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

// --- fake WordPress -----------------------------------------------------------------------
let scenario = {};
let hits = {};
const server = createServer((req, res) => {
  const path = req.url ?? '';
  hits[path] = (hits[path] ?? 0) + 1;
  const n = hits[path];
  if (path.startsWith('/?rest_route=/newton/v1/export')) {
    if (req.headers['x-newton-token'] !== TOKEN) { res.writeHead(401).end(); return; }
    if (n <= (scenario.exportFailures ?? 0)) { res.writeHead(503).end('busy'); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(scenario.body(base)));
    return;
  }
  if (path.startsWith('/wp-content/uploads/')) {
    if (path.includes('hang')) return; // never answers: must time out, not stall the build
    if (path.includes('flaky') && n === 1) { res.writeHead(500).end(); return; }
    res.writeHead(200, { 'content-type': 'image/jpeg' }).end(JPEG);
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });

const stamp = { approved_by: 'bgh@newton.edu.vn', approved_at: '01/12/2026 08:00' };
const goodNews = (b) => ({
  id: 7, slug: 'ngay-hoi', title: 'Ngày hội', date: '2026-12-01', summary: 'Tóm tắt', category: 'su-kien',
  html: `<p>Ảnh <img src="${b}/wp-content/uploads/2026/12/flaky.jpg"></p>`, ...stamp,
});

function runSync(env = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'wp-sync-test-'));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SYNC], {
      cwd,
      env: { ...process.env, WP_API_URL: base, NEWTON_WP_TOKEN: TOKEN, WP_SYNC_OPTIONAL: '', WP_SYNC_RETRY_BASE_MS: '20', WP_SYNC_DOWNLOAD_TIMEOUT_MS: '500', ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      const reportFile = join(cwd, '.astro/wp-sync-report.json');
      const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')) : null;
      resolve({ code, out, cwd, report });
    });
  });
}
const cleanup = (cwd) => rmSync(cwd, { recursive: true, force: true });

// --- tests ----------------------------------------------------------------------------------
test('WordPress briefly down (2x 503): sync retries and succeeds', async () => {
  hits = {};
  scenario = { exportFailures: 2, body: (b) => ({ schema_version: 1, news: [goodNews(b)] }) };
  const r = await runSync();
  try {
    assert.equal(r.code, 0, r.out);
    assert.equal(r.report.counts.news, 1);
    assert.ok(r.report.http.retries >= 3, 'export retried twice + flaky image once');
    const md = readFileSync(join(r.cwd, 'src/content/news/wp/7-ngay-hoi.md'), 'utf8');
    assert.match(md, /\/wp-media\/2026\/12\/flaky\.jpg/, 'flaky image was retried and localised');
  } finally { cleanup(r.cwd); }
});

test('one broken item is skipped, the rest still publish', async () => {
  hits = {};
  scenario = {
    body: (b) => ({
      news: [goodNews(b), { id: 8, date: '2026-12-02', html: '<p>no title</p>', ...stamp }, { id: 9, title: 'Chưa duyệt', date: '2026-12-02' }],
      menus: [{ id: 1, week_start: '30/11/2026', days: [{ date: '30/11/2026', breakfast: 'Cháo', lunch: 'Cơm', afternoon: 'Sữa', snack: null }], ...stamp }],
    }),
  };
  const r = await runSync();
  try {
    assert.equal(r.code, 0, r.out);
    assert.equal(r.report.counts.news, 1);
    assert.equal(r.report.counts.menus, 1);
    assert.equal(r.report.skipped.length, 2, r.report.skipped.join('\n'));
    assert.match(r.report.skipped.join('\n'), /news 8.*title/);
    assert.match(r.report.skipped.join('\n'), /news 9.*approved_by/);
    assert.equal(r.report.schema_version, 1, 'missing schema_version means v1');
    const menu = JSON.parse(readFileSync(join(r.cwd, 'src/data/menus/wp/menu-1.json'), 'utf8'));
    assert.equal('snack' in menu.days[0], false, 'null snack dropped (Astro schema rejects null)');
  } finally { cleanup(r.cwd); }
});

test('a hanging download times out without stalling the build', async () => {
  hits = {};
  scenario = {
    body: (b) => ({ news: [{ ...goodNews(b), html: `<img src="${b}/wp-content/uploads/hang.jpg">` }] }),
  };
  const t0 = Date.now();
  const r = await runSync();
  try {
    assert.equal(r.code, 0, r.out);
    assert.equal(r.report.counts.news, 1);
    assert.equal(r.report.http.downloads_failed, 1);
    assert.ok(Date.now() - t0 < 10_000, 'finished quickly');
  } finally { cleanup(r.cwd); }
});

test('newer schema_version than the site understands stops the build', async () => {
  hits = {};
  scenario = { body: () => ({ schema_version: 2, news: [] }) };
  const r = await runSync();
  try {
    assert.equal(r.code, 1);
    assert.match(r.out, /schema_version 2/);
    assert.equal(r.report.outcome, 'failed');
  } finally { cleanup(r.cwd); }
  const opt = await runSync({ WP_SYNC_OPTIONAL: '1' });
  try { assert.equal(opt.code, 0, 'WP_SYNC_OPTIONAL=1 falls back to repo content'); } finally { cleanup(opt.cwd); }
});

test('wrong token: no retries, clear message, token never printed', async () => {
  hits = {};
  scenario = { body: () => ({}) };
  const r = await runSync({ NEWTON_WP_TOKEN: 'wrong-token-zzzz' });
  try {
    assert.equal(r.code, 1);
    assert.match(r.out, /HTTP 401 \(wrong NEWTON_WP_TOKEN\?\)/);
    assert.equal(hits['/?rest_route=/newton/v1/export'], 1, '401 is not retried');
    assert.equal(r.out.includes('wrong-token-zzzz'), false);
  } finally { cleanup(r.cwd); }
});

test('WordPress unreachable: fails, or falls back when optional', async () => {
  const env = { WP_API_URL: 'http://127.0.0.1:1' };
  const r = await runSync(env);
  try { assert.equal(r.code, 1); assert.match(r.out, /cannot reach/); } finally { cleanup(r.cwd); }
  const opt = await runSync({ ...env, WP_SYNC_OPTIONAL: '1' });
  try { assert.equal(opt.code, 0); assert.equal(opt.report.outcome, 'skipped-optional'); } finally { cleanup(opt.cwd); }
});

test('sync output only contains what WordPress sent (old files cleared)', async () => {
  hits = {};
  scenario = { body: (b) => ({ news: [goodNews(b)] }) };
  const r = await runSync();
  try {
    assert.deepEqual(readdirSync(join(r.cwd, 'src/content/news/wp')).filter((f) => f.endsWith('.md')), ['7-ngay-hoi.md']);
  } finally { cleanup(r.cwd); }
});

test('PII detector and redaction', () => {
  assert.deepEqual(findPii('Gọi 0912 345 678').map((h) => h.key), ['0912345678']);
  assert.deepEqual(findPii('+84 912-345-678').map((h) => h.key), ['0912345678']);
  assert.deepEqual(findPii('a.b@gmail.com, logo@2x.png').map((h) => h.key), ['a.b@gmail.com']);
  assert.deepEqual(findPii('CCCD 001234567890').map((h) => h.kind), ['cccd']);
  assert.deepEqual(findPii('08/12/2026 – học phí 3.500.000 đ – 07:00-17:30'), []);
  const masked = redact('token abc-secret, mẹ bé: 0912345678, me@x.com', ['abc-secret']);
  assert.equal(/abc-secret|0912345678|me@x\.com/.test(masked), false, masked);
});

test('pool keeps order and limits concurrency', async () => {
  let running = 0; let peak = 0;
  const out = await pool([5, 1, 3, 2, 4], 2, async (x) => {
    running++; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, x * 3));
    running--;
    return x * 10;
  });
  assert.deepEqual(out, [50, 10, 30, 20, 40]);
  assert.equal(peak, 2);
});
