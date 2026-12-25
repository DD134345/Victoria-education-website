# Victoria education website

Static website for a new kindergarten in the Victoria Education system (Vietnam), built with
[Astro](https://astro.build). It is the website half of
[n8n-school-ops](https://github.com/DD134345/n8n-school-ops), which drafts and publishes its news
through n8n with a human approval step.

> Status: in development. Content and photos are still being filled in.

## Features

- Vietnamese-language site: introduction, teachers, classes, daily schedule and menu, admissions,
  photo library, news, notices, contact
- Mandatory public-disclosure pages (`/cong-khai/`) with an archive
- Content lives in `src/content/` (Markdown) and `src/data/` (JSON), so non-developers and
  n8n can update it without touching components
- News entries carry an `approved` flag: unapproved entries never reach the built site
- Sitemap, RSS feed, security headers and redirects for Cloudflare Pages

## Festive themes

A news post with `theme: giang-sinh` or `theme: tet` (field "Giao diện lễ hội" in the posting form) gets that festival's scene, colours and animations. Themes live in `src/lib/themes.ts`, `src/styles/festive.css` and `src/components/festive/`; `scripts/verify-form.mjs` keeps the form choices in step. Posts without a cover can show an existing school photo through `library_photo`, captioned as an archive photo.

## Quality checks

`npm run verify` builds the site and runs checks for:

- **approval**: fails if an unapproved entry leaks into the build
- **SEO**, **routes**, **libraries** and **colour contrast**
- **EXIF**: photo metadata (including location) is stripped from every image at build time
- **PII** (`verify-pii`, also part of `npm run build`): fails if a phone number, email or citizen
  ID number that is not the school's own contact appears on the built site, for example a parent's
  number pasted into a WordPress post. Cloudflare keeps the previous version live when a build
  fails. Numbers that are meant to be public go in `src/data/pii-allowlist.json`.
- **WordPress sync failures** (`npm run test:wp-sync`): a fake WordPress that answers 503, hangs,
  sends broken items or a future schema version, to prove the sync copes

## WordPress sync

`scripts/wp-sync.mjs` runs before every build and pulls approved content from WordPress.

- Brief WordPress or network outages are retried (3 tries, growing wait); files download a few at
  a time and each file only once.
- The export is checked against `scripts/lib/wp-export-schema.mjs`. One malformed or unapproved
  item is skipped with a warning and everything else still publishes. If WordPress starts sending
  a newer `schema_version` than the site understands, the build stops instead of guessing.
- The token, emails and phone numbers are masked in the build log.
- Each run prints a one-line summary (counts, files, retries, skips, time) and writes the detail to
  `.astro/wp-sync-report.json` (local only, never deployed).

## Run locally

Requires Node 22.12+.

```bash
npm install
npm run dev        # http://localhost:4321
npm run build      # must pass before any commit
npm run verify     # full build + checks
```

Production builds need `PUBLIC_SITE_URL` set (Cloudflare Pages environment variable).

## Photos

`npm run photos:shotlist` lists the photos still needed; `npm run photos:import` previews an
import from `photo-inbox/` and `npm run photos:apply` applies it. Only publish photos of
children with a signed consent on record.
