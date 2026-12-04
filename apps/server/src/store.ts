// Channel snapshots and SSE subscribers, with a durable channel directive.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { TriageOutcome } from "./triage.js";

import { DEFAULT_DIRECTIVE } from "./shift-presets.js";

export const MAX_SIGNALS_PER_CHANNEL = 50;
export const CHANNEL_IDLE_GC_MS = 6 * 60 * 60 * 1000; // 6 hours
export const GC_SWEEP_MS = 10 * 60 * 1000; // every 10 minutes

export type SignalRecord = {
  id: string;
  channelId: string;
  source: string;
  sender: string | null;
  content: string;
  receivedAt: string;
  triage: TriageOutcome;
  urgencyHint?: string;
  /** Optional evidence link shown beside the telegram (spec 04, REQ-74). */
  link?: string;
  /** Optional caller-supplied idempotency key (spec 04, REQ-77). */
  dedupKey?: string;
  demonstration?: true;
  delivery?: "ordinary" | "explicit";
  /** Server-assigned provenance for the authorized Crew session watcher. */
  crewWatch?: true;
};

export type ChannelState = {
  channelId: string;
  directive: string;
  active: boolean;
  signals: SignalRecord[];
  /** Live SSE subscribers: each is a function that pushes one event. */
  clients: Set<(event: Record<string, unknown>) => Promise<void>>;
  createdAt: number;
  lastActiveAt: number;
  /** Timestamps of simulator runs for 2-runs/min rate limit */
  simulatorRuns: number[];

};

export const channels = new Map<string, ChannelState>();

type Rules = Pick<ChannelState, "directive" | "active">;
let rulesFile: string | undefined;
const savedRules = new Map<string, Rules>();
export function configureRules(file?: string) {
  rulesFile = file;
  if (file && existsSync(file)) {
    for (const [id, rules] of Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, Rules>)) savedRules.set(id, rules);
  }
}

export function saveRules(ch: ChannelState, rules: Rules) {
  const next = new Map(savedRules).set(ch.channelId, rules);
  if (rulesFile) {
    const tmp = `${rulesFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(next)), { mode: 0o600 });
    renameSync(tmp, rulesFile);
  }
  savedRules.set(ch.channelId, rules);
  Object.assign(ch, rules);
  touchChannel(ch);
}

export function getOrCreateChannel(channelId: string): ChannelState {
  let ch = channels.get(channelId);
  if (!ch) {
    ch = {
      channelId,
      directive: DEFAULT_DIRECTIVE,
      active: true,
      ...savedRules.get(channelId),
      signals: [],
      clients: new Set(),
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      simulatorRuns: [],
    };
    channels.set(channelId, ch);
  }
  return ch;
}

export function touchChannel(ch: ChannelState): void {
  ch.lastActiveAt = Date.now();
}

export function storeSignal(ch: ChannelState, signal: SignalRecord): void {
  const index = ch.signals.findIndex(({ id }) => id === signal.id);
  if (index >= 0) ch.signals.splice(index, 1);
  ch.signals.push(signal);
  if (ch.signals.length > MAX_SIGNALS_PER_CHANNEL) {
    const terminalIndex = ch.signals.findIndex(({ triage }) => triage.decision !== "PENDING");
    ch.signals.splice(Math.max(terminalIndex, 0), 1);
  }
  touchChannel(ch);
}

/** Find a signal in the channel window by dedup key (spec 04, REQ-77). */
export function findByDedupKey(ch: ChannelState, key: string, explicit: boolean, crewWatch = false): SignalRecord | undefined {
  return ch.signals.find((s) => s.dedupKey === key && (s.crewWatch === true) === crewWatch &&
    (s.delivery ?? (s.triage.mode === "explicit" ? "explicit" : "ordinary")) === (explicit ? "explicit" : "ordinary"));
}

export async function broadcast(ch: ChannelState, event: Record<string, unknown>): Promise<void> {
  await Promise.all([...ch.clients].map(async (send) => {
    try {
      await send(event);
    } catch {
      // Dead client — the SSE abort handler removes it; ignore here.
      ch.clients.delete(send);
    }
  }));
}

/** Drop channels idle > 6h with no live clients. Runs on a timer. */
export function gcSweep(): number {
  const now = Date.now();
  let dropped = 0;
  for (const [id, ch] of channels) {
    if (ch.clients.size === 0 && !ch.signals.some((s) => s.triage.decision === "PENDING") && now - ch.lastActiveAt > CHANNEL_IDLE_GC_MS) {
      channels.delete(id);
      dropped++;
    }
  }
  return dropped;
}

/** Check simulator rate limit: 2 runs per minute per channel. */
export function checkSimulatorRateLimit(ch: ChannelState): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const oneMinuteAgo = now - 60_000;
  
  // Keep only runs within the last minute
  ch.simulatorRuns = ch.simulatorRuns.filter((t) => t > oneMinuteAgo);
  
  if (ch.simulatorRuns.length >= 2) {
    const oldest = ch.simulatorRuns[0]!;
    const retryAfterSec = Math.ceil((oldest + 60_000 - now) / 1000);
    return { allowed: false, retryAfterSec };
  }
  
  ch.simulatorRuns.push(now);
  return { allowed: true, retryAfterSec: 0 };
}

export function startGcSweep(): NodeJS.Timeout {
  return setInterval(() => {
    const dropped = gcSweep();
    if (dropped > 0) console.log(`[gc] dropped ${dropped} idle channel(s)`);
  }, GC_SWEEP_MS);
}
