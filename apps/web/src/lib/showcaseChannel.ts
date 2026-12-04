import { CHANNEL_RE } from "./pagerModel";

export const SHOWCASE_CHANNEL_STORAGE_KEY = "signal99:showcase:channel:v1";
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function randomSuffix(length = 6, rng?: () => number): string {
  let out = "";
  if (!rng && typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i++) {
      out += ALPHABET[bytes[i] % ALPHABET.length];
    }
    return out;
  }
  const next = rng ?? Math.random;
  for (let i = 0; i < length; i++) {
    out += ALPHABET[Math.floor(next() * ALPHABET.length) % ALPHABET.length];
  }
  return out;
}

export function isShowcaseRoute(pathname: string, search: string): boolean {
  const clean = pathname.replace(/\/+$/, "");
  if (clean === "/showcase") return true;
  const query = new URLSearchParams(search);
  return query.get("showcase") === "1";
}

/**
 * Resolve the isolated sandbox channel for a /showcase visitor:
 * 1. Explicit valid ?channel= or ?ch= in URL wins (does not overwrite storage).
 * 2. Otherwise read persisted channel from storage.
 * 3. Otherwise generate `judge-<6 alnum>` and persist it so concurrent judges
 *    never collide and refresh preserves pending pages.
 */
export function resolveShowcaseChannel(
  search: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
  rng?: () => number,
): string {
  const q = new URLSearchParams(search);
  const explicit = (q.get("channel") ?? q.get("ch") ?? "").trim();
  if (CHANNEL_RE.test(explicit)) return explicit;

  const store = storage === undefined ? safeLocalStorage() : storage;
  if (store) {
    try {
      const existing = (store.getItem(SHOWCASE_CHANNEL_STORAGE_KEY) ?? "").trim();
      if (CHANNEL_RE.test(existing)) return existing;
    } catch {
      // Storage read blocked; fall through to fresh channel.
    }
  }

  const fresh = `judge-${randomSuffix(6, rng)}`;
  if (store) {
    try {
      store.setItem(SHOWCASE_CHANNEL_STORAGE_KEY, fresh);
    } catch {
      // Storage write blocked; still usable in memory for this session.
    }
  }
  return fresh;
}

function safeLocalStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}
