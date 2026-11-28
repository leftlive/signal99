/**
 * Evidence link guard (spec 04, REQ-75). The server already rejects
 * anything but absolute http(s) links; the client checks again so a bad
 * value can never become a clickable `javascript:` or `data:` href.
 */
export function safeEvidenceHref(link: unknown): string | null {
  if (typeof link !== "string" || link.length === 0 || link.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.toString();
}
