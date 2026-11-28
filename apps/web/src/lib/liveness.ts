/**
 * Spec 05 B: truthful standby (REQ-96–99). Pure functions, no DOM.
 */

export const LINK_SILENCE_MS = 40_000;
export const OP_FRESH_MS = 45_000;

export type ServerLiveness = {
  serverNow: string;
  operator: { instance: string; lastSeenAt: string } | null;
  lastWorker: { agent: string; at: string; dutyId?: string; status?: string } | null;
  pending: number;
};

export type LinkState = "ok" | "lost";
export type OpState = "fresh" | "stale" | "none" | "unknown";

export type Standby = {
  link: LinkState;
  op: OpState;
  opAgeSec: number | null;
  workerAgeSec: number | null;
  pending: number;
};

/**
 * @param sseOpen    EventSource readyState is OPEN
 * @param lastEventMs local time of the last SSE event (any type, incl. heartbeat)
 * @param live       last liveness snapshot from the server (may be null)
 * @param liveAtMs   local time that snapshot arrived (maps server clock to local)
 */
export function computeStandby(
  sseOpen: boolean,
  lastEventMs: number | null,
  live: ServerLiveness | null,
  liveAtMs: number | null,
  nowMs: number,
  pending: number,
): Standby {
  const link: LinkState = sseOpen && lastEventMs !== null && nowMs - lastEventMs <= LINK_SILENCE_MS ? "ok" : "lost";
  const serverNowMs = live && liveAtMs !== null ? Date.parse(live.serverNow) + (nowMs - liveAtMs) : null;
  const ageSec = (iso: string | undefined) =>
    iso && serverNowMs !== null ? Math.max(0, Math.floor((serverNowMs - Date.parse(iso)) / 1000)) : null;
  const opAgeSec = ageSec(live?.operator?.lastSeenAt);
  let op: OpState;
  if (link === "lost") op = "unknown";
  else if (!live?.operator) op = "none";
  else op = opAgeSec !== null && opAgeSec * 1000 <= OP_FRESH_MS ? "fresh" : "stale";
  return { link, op, opAgeSec, workerAgeSec: ageSec(live?.lastWorker?.at), pending };
}

export function fmtAge(sec: number | null): string {
  if (sec === null) return "-";
  if (sec < 60) return `${sec}S`;
  if (sec < 3600) return `${Math.floor(sec / 60)}M`;
  return `${Math.floor(sec / 3600)}H`;
}

/** LCD lines: uppercase ASCII only (pager-protocol). */
export function standbyLines(s: Standby): string[] {
  const op =
    s.op === "unknown" ? "OP ?" : s.op === "none" ? "OP NONE" : s.op === "stale" ? "OP STALE" : `OP ${fmtAge(s.opAgeSec)}`;
  const lines = ["STANDBY // FOCUS FIREWALL ACTIVE", `${s.link === "ok" ? "LINK OK" : "LINK LOST"} - ${op} - PENDING ${s.pending}`];
  if (s.workerAgeSec !== null && s.link === "ok") lines.push(`WRK ${fmtAge(s.workerAgeSec)}`);
  return lines;
}

export type AlarmState = "ok" | "linkLost" | "opStale";

export function alarmStateOf(s: Standby): AlarmState {
  if (s.link === "lost") return "linkLost";
  if (s.op === "stale") return "opStale";
  return "ok";
}

/** REQ-99: beep once when entering a bad state; re-arm only after ok. */
export function alarmStep(prev: AlarmState, next: AlarmState): { state: AlarmState; beep: boolean } {
  return { state: next, beep: next !== "ok" && next !== prev };
}
