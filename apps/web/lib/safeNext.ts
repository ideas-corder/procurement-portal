/**
 * Where to send the user after sign-in, from `?next=` (audit A6: open redirect).
 *
 * Only a path inside this site is honoured; anything else falls back. The old
 * check (starts with '/', not with '//') let `/%09/evil.example` through: the
 * tab is dropped when the URL is resolved, leaving `//evil.example`, which the
 * browser treats as another site. So control characters and backslashes are
 * refused outright (before and after one round of decoding, in case the value
 * was encoded twice), and the value is resolved against a fixed placeholder
 * origin: if it lands anywhere else, it was not a local path.
 */
const BASE = 'http://local.invalid';
const UNSAFE = /[\u0000-\u001f\u007f\\]/;

export function safeNext(raw: unknown, fallback = '/dashboard'): string {
  if (typeof raw !== 'string' || raw === '') return fallback;
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { return fallback; }
  for (const s of [raw, decoded]) {
    if (UNSAFE.test(s) || !s.startsWith('/') || s.startsWith('//')) return fallback;
  }
  let u: URL;
  try { u = new URL(raw, BASE); } catch { return fallback; }
  if (u.origin !== BASE) return fallback;
  return u.pathname + u.search + u.hash;
}
