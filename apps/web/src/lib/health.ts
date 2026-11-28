/**
 * Spec 05 REQ-107: the badge follows /api/health. The server also pushes the
 * same `{mode, ai}` on SSE init, heartbeat (15 s) and every signal, so a page
 * kept open sees fallback and recovery without a reconnect.
 */
export type Health = { mode: string; ai?: { configured: boolean; lastOutcome: string; lastError?: string } };

function isHealth(v: unknown): v is Health {
  if (typeof v !== "object" || v === null) return false;
  const h = v as Record<string, unknown>;
  if (h.mode !== "llm" && h.mode !== "local-fallback") return false;
  if (h.ai === undefined) return true;
  const a = h.ai as Record<string, unknown>;
  return typeof a === "object" && a !== null && typeof a.configured === "boolean" && typeof a.lastOutcome === "string";
}

/** Take `health` from an SSE event if it carries a valid one; otherwise keep the previous value. */
export function nextHealth(prev: Health | null, event: { health?: unknown }): Health | null {
  return isHealth(event.health) ? event.health : prev;
}
