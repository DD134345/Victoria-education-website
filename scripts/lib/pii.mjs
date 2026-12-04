// PII helpers shared by scripts/wp-sync.mjs (log redaction) and scripts/verify-pii.mjs (build gate).
// The site is about young children: a parent's phone number, a private email or an ID number
// typed into a WordPress post must never reach the public site or the build logs.

// Vietnamese phone numbers: 0 or +84, then 9-10 more digits, optionally split by single spaces,
// dots or dashes (0912 345 678, 024.3999.8888, +84 912-345-678).
export const PHONE_RE = /(?<![\d+])(?:\+?84[\s.-]?|0)(?:\d[\s.-]?){8,9}\d(?!\d)/g;
// Email addresses. The TLD must be letters so "logo@2x.png" style file names are ignored below.
export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Vietnamese citizen ID (CCCD): 12 digits starting with 0, written without separators.
export const CCCD_RE = /(?<!\d)0\d{11}(?!\d)/g;

const FILE_EXT = /\.(png|jpe?g|webp|avif|gif|svg|css|js)$/i;

/** Digits only, with +84 / 84 country code turned into a leading 0, so "+84 86 656 9299" == "0866569299". */
export function normalisePhone(s) {
  const d = String(s).replace(/\D/g, '');
  return d.startsWith('84') && d.length >= 11 ? `0${d.slice(2)}` : d;
}

/** Every phone / email / CCCD found in plain text, normalised for allowlist comparison. */
export function findPii(text) {
  const t = String(text ?? '');
  const hits = [];
  for (const m of t.matchAll(PHONE_RE)) hits.push({ kind: 'phone', raw: m[0], key: normalisePhone(m[0]) });
  for (const m of t.matchAll(EMAIL_RE)) {
    if (!FILE_EXT.test(m[0])) hits.push({ kind: 'email', raw: m[0], key: m[0].toLowerCase() });
  }
  for (const m of t.matchAll(CCCD_RE)) {
    // A 12-digit run that is really a phone with +84 already counted above is not reported twice.
    if (!hits.some((h) => h.kind === 'phone' && h.key === normalisePhone(m[0]))) hits.push({ kind: 'cccd', raw: m[0], key: m[0] });
  }
  return hits;
}

const maskPhone = (s) => { const d = s.replace(/\D/g, ''); return `${d.slice(0, 2)}${'*'.repeat(Math.max(d.length - 4, 3))}${d.slice(-2)}`; };
const maskEmail = (s) => { const [user, host] = s.split('@'); return `${user.slice(0, 1)}***@${host}`; };

/**
 * Mask secrets and personal data before text goes to a log.
 * @param {unknown} text
 * @param {string[]} secrets exact values (tokens, passwords) to hide completely
 */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[REDACTED]');
  return out
    .replace(EMAIL_RE, (m) => (FILE_EXT.test(m) ? m : maskEmail(m)))
    .replace(PHONE_RE, maskPhone)
    .replace(CCCD_RE, maskPhone);
}
