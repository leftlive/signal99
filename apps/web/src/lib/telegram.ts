/**
 * LCD text for a telegram (steering pager-protocol): `<CODE> <TEXT>`, at most
 * 40 characters in total, so TEXT is at most 36. The server sanitizer already
 * enforces this. The client checks again so an old or foreign server can
 * never overflow the LCD.
 */
export const TELEGRAM_MAX_LEN = 40;
export const PAGER_TEXT_MAX_LEN = TELEGRAM_MAX_LEN - 4;
const CODES = new Set(["911", "404", "200", "001"]);

/** Returns the exact LCD string (5–40 chars), or null when nothing valid is left to show. */
export function telegramDisplay(code: string, text: string): string | null {
  if (!CODES.has(code)) return null;
  const clean = String(text)
    .toUpperCase()
    .replace(/[^A-Z0-9 \-/:().]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PAGER_TEXT_MAX_LEN)
    .trim();
  if (clean.length === 0) return null;
  return `${code} ${clean}`;
}
