/**
 * Hard sanitizer for the pager telegram `<CODE> <TEXT>` (40 chars total).
 * Pure function — no I/O, no side-effects. Unit-tested.
 * Implements the SIGNAL-99 pager protocol.
 *   1. Decompose with NFKD, remove marks, then uppercase.
 *   2. Convert whitespace to spaces and strip everything outside [A-Z0-9 -/:().].
 *   3. Collapse whitespace runs to a single space; trim.
 *   4. Truncate to 36 chars (40 minus code + space), preferring the last space.
 *   5. Empty result -> { ok: false, reason: empty-after-sanitize }.
 */

/** Whole telegram `<CODE> <TEXT>` limit (steering pager-protocol). */
export const TELEGRAM_MAX_LEN = 40;
/** 3-digit urgency code + one space. */
export const CODE_PREFIX_LEN = 4;
/** PAGER_TEXT limit: 36. */
export const PAGER_MAX_LEN = TELEGRAM_MAX_LEN - CODE_PREFIX_LEN;

/** The exact string the LCD shows. */
export function formatTelegram(code: string, text: string): string {
  return `${code} ${text}`;
}

export type SanitizeOk = { ok: true; text: string };
export type SanitizeDrop = { ok: false; reason: "empty-after-sanitize" };
export type SanitizeResult = SanitizeOk | SanitizeDrop;

const ALLOWED_RE = /[^A-Z0-9 \-\/:().]/g;

export function sanitizePagerText(raw: string): SanitizeResult {
  let s = raw.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().replace(/\s/g, " ");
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
  return { ok: true, text: s };
}
