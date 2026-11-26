/**
 * Hard sanitizer for the 40-character pager telegram.
 * Pure function — no I/O, no side-effects. Unit-tested.
 * Implements the SIGNAL-99 pager protocol.
 *   1. Uppercase.
 *   2. Strip everything outside [A-Z0-9 -/:().].
 *   3. Collapse whitespace runs to a single space; trim.
 *   4. Truncate to 40 chars, preferring the last space within 40.
 *   5. Empty result -> { ok: false, reason: empty-after-sanitize }.
 */

export const PAGER_MAX_LEN = 40;

export type SanitizeOk = { ok: true; text: string };
export type SanitizeDrop = { ok: false; reason: "empty-after-sanitize" };
export type SanitizeResult = SanitizeOk | SanitizeDrop;

const ALLOWED_RE = /[^A-Z0-9 \-\/:().]/g;

export function sanitizePagerText(raw: string): SanitizeResult {
  let s = raw.toUpperCase();
  s = s.replace(ALLOWED_RE, "");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length === 0) {
    return { ok: false, reason: "empty-after-sanitize" };
  }
  if (s.length > PAGER_MAX_LEN) {
    const candidate = s.slice(0, PAGER_MAX_LEN);
    const lastSpace = candidate.lastIndexOf(" ");
    s = lastSpace > 0 ? candidate.slice(0, lastSpace) : candidate;
    s = s.trim();
  }
  if (s.length === 0) {
    return { ok: false, reason: "empty-after-sanitize" };
  }
  return { ok: true, text: s };
}
