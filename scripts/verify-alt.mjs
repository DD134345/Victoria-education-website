#!/usr/bin/env node
// Checklist item 9: every <img> in dist/ has an alt attribute, and no alt text
// is just a file name. alt="" is allowed only on images marked aria-hidden or
// role="presentation" (decorative).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const walk = (d) => readdirSync(d, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
let files;
try { files = walk('dist').filter((f) => f.endsWith('.html')); }
catch { console.error('[verify-alt] dist/ missing; run astro build'); process.exit(1); }

let imgs = 0, failures = 0;
for (const f of files) {
  for (const [tag] of readFileSync(f, 'utf8').matchAll(/<img\b[^>]*>/gi)) {
    imgs++;
    // Astro renders alt="" as a bare `alt` attribute: treat that as empty alt.
    const alt = tag.match(/\salt(?:=(?:"([^"]*)"|'([^']*)'))?(?=[\s>\/])/i);
    const decorative = /aria-hidden="true"|role="presentation"/i.test(tag);
    let why = '';
    if (!alt) why = 'missing alt';
    else {
      const text = (alt[1] ?? alt[2] ?? '').trim();
      if (!text && !decorative) why = 'empty alt on a non-decorative image';
      else if (/\.(jpe?g|png|webp|avif|svg|gif)$/i.test(text)) why = `alt is a file name ("${text}")`;
    }
    if (why) { failures++; console.error(`[verify-alt] FAIL: ${f}: ${why}: ${tag.slice(0, 120)}`); }
  }
}
if (failures) { console.error(`[verify-alt] ${failures} failure(s).`); process.exit(1); }
console.log(`[verify-alt] OK - ${imgs} images in ${files.length} pages all have proper alt text.`);
