#!/usr/bin/env node
// The posting form (.pages.yml) offers fixed choices that the site must understand:
// every festive theme needs a key in src/lib/themes.ts, a block in festive.css, and every
// "Ảnh có sẵn" choice needs its photo file.
import { existsSync, readFileSync } from 'node:fs';
import { THEME_KEYS, NO_THEME } from '../src/lib/themes.ts';

const form = readFileSync('.pages.yml', 'utf8');
const css = readFileSync('src/styles/festive.css', 'utf8');
const choices = (field) => {
  const start = form.indexOf(`- name: ${field}\n`);
  const next = form.indexOf('\n      - ', start + 1);
  return [...form.slice(start, next).matchAll(/\{ value: ([^,]+),/g)].map((m) => m[1]);
};
const errors = [];
const themes = choices('theme');
if (themes.join() !== [NO_THEME, ...THEME_KEYS].join()) errors.push(`theme choices (${themes}) differ from src/lib/themes.ts`);
for (const k of THEME_KEYS) if (!css.includes(`[data-theme='${k}']`)) errors.push(`no colours for theme ${k} in festive.css`);
const photos = choices('library_photo');
if (photos.length < 2) errors.push('no library_photo choices found');
for (const p of photos) if (p !== NO_THEME && !existsSync(`src/assets/photos/${p}.jpg`)) errors.push(`library photo missing: ${p}`);
if (errors.length) { errors.forEach((e) => console.error(`[verify-form] FAIL: ${e}`)); process.exit(1); }
console.log(`[verify-form] OK - ${THEME_KEYS.length} themes and ${photos.length - 1} library photos match the site.`);
