// Reads the owner's Crew session list and hands it to the SIGNAL-99 backend,
// which filters it mechanically and sends only new waits to triage. Runs in the
// sidebar page and in the Crew background window; the backend deduplicates, so
// both running at once is harmless.

export const WATCH_INTERVAL_MS = 120_000;
const FIELDS = ["key", "title", "agent", "mode", "running", "waiting_for_input", "needs_input", "pending_approval",
  "has_options", "interrupted", "unread_failed", "last_message", "last_agent_ts", "last_activity_ts", "turn_gen", "turn"];

export function slimSlots(slots) {
  return (Array.isArray(slots) ? slots : []).slice(0, 500).map((slot) => {
    const result = Object.fromEntries(FIELDS.filter((field) => slot?.[field] !== undefined).map((field) => [field, slot[field]]));
    if (typeof result.last_message === "string") result.last_message = result.last_message.slice(0, 240);
    return result;
  });
}

/**
 * Start the loop. `listSlots` reads GET /api/chat/slots, `submit` posts a round.
 * `onResult` gets { ok, status?, error? } after every round. Returns { stop, poke }.
 */
export function startSessionWatch({ listSlots, submit, origin, onResult, intervalMs = WATCH_INTERVAL_MS }) {
  let stopped = false;
  let running = false;
  let again = false;
  let timer;
  async function round() {
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    try {
      let slots;
      try {
        slots = await listSlots();
      } catch (error) {
        onResult?.({ ok: false, error: "session_access", status: error?.status });
        return;
      }
      try {
        onResult?.({ ok: true, result: await submit({ slots: slimSlots(slots), origin }) });
      } catch (error) {
        onResult?.({ ok: false, error: "backend", message: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      running = false;
      if (again && !stopped) { again = false; void round(); }
    }
  }
  void round();
  timer = setInterval(round, intervalMs);
  let pokeTimer;
  return {
    stop() { stopped = true; clearInterval(timer); clearTimeout(pokeTimer); },
    // Crew pushed a session change: check soon, at most once per 5 seconds.
    poke() { if (!pokeTimer) pokeTimer = setTimeout(() => { pokeTimer = undefined; void round(); }, 5000); },
  };
}
