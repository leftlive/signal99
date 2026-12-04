import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SignalRecord } from "./store.js";
import type { TriageOutcome } from "./triage.js";

export const CREW_SESSION_SOURCE = "crew-session";
export const CREW_SESSION_SENDER = "crew:session-watch";
export const CREW_SESSION_TEXT = "Crew session needs attention.";
export const CREW_SESSION_TELEGRAM = "CREW SESSION NEEDS ATTENTION";
export const WAIT_ENDED_NOTE = " · not paged: the session stopped waiting before the verdict";
export const crewWaitText = {
  approval: "Crew session is waiting for the user to approve a tool call.",
  question: "Crew session is waiting for the user to answer a question.",
  error: "Crew session stopped with an error.",
  waiting: "Crew session is idle and waiting for the user's reply.",
  stalled: "Crew session is still running with no progress for over 30 minutes.",
} as const;

export function isCrewSession(signal: SignalRecord) {
  return signal.crewWatch === true;
}

export function crewWatchKey(waitId: string) {
  return "crew-session:" + createHash("sha256").update(waitId).digest("hex").slice(0, 32);
}

/** Old watch journal entries may record duplicate hits. Corroborate them with the signal record. */
export function legacyWatchKeys(dataDir: string) {
  const keys = new Map<string, string>();
  try {
    const { waits } = JSON.parse(readFileSync(join(dataDir, "session-watch.json"), "utf8")) as {
      waits?: Record<string, { signalId?: string; waitId?: string }>;
    };
    for (const [slot, wait] of Object.entries(waits ?? {})) {
      if (typeof wait?.signalId === "string" && typeof wait.waitId === "string" && wait.waitId.startsWith(slot + "@")) {
        keys.set(wait.signalId, crewWatchKey(wait.waitId));
      }
    }
  } catch { /* No readable legacy watch association. */ }
  return keys;
}

export function crewSessionVerdict(outcome: TriageOutcome, waitEnded = false): TriageOutcome {
  if (outcome.decision === "PENDING") return outcome; // Local queue/provider status only.
  return {
    decision: outcome.decision,
    urgency_code: outcome.urgency_code,
    mode: outcome.mode,
    pager_text: outcome.decision === "PASS" ? CREW_SESSION_TELEGRAM : "",
    reason: (outcome.decision === "PASS" ? "Crew session passed shift rules." : "Crew session filtered by shift rules.") +
      (waitEnded ? WAIT_ENDED_NOTE : ""),
  };
}

export function restoreCrewSessionSignal(signal: SignalRecord, legacyKey?: string): SignalRecord {
  const legacy = legacyKey !== undefined && signal.dedupKey === legacyKey &&
    signal.source === CREW_SESSION_SOURCE && signal.sender === CREW_SESSION_SENDER &&
    signal.delivery !== "explicit" && signal.triage.mode !== "explicit";
  if (!isCrewSession(signal) && !legacy) return signal;
  const safeContent = Object.values(crewWaitText).some((text) => text === signal.content) || signal.content === CREW_SESSION_TEXT;
  const triage = !safeContent && signal.triage.decision === "PENDING"
    ? { ...signal.triage, reason: "Received · waiting for the selected triage client" }
    : crewSessionVerdict(signal.triage, signal.triage.reason.endsWith(WAIT_ENDED_NOTE));
  return { ...signal, crewWatch: true, content: safeContent ? signal.content : CREW_SESSION_TEXT, triage };
}
