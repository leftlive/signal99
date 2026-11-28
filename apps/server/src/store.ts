// In-memory channel store (Day 1).
// Zero external database by design — see .kiro/steering/architecture-guards.md

import type { TriageOutcome } from "./triage.js";

export const DEFAULT_DIRECTIVE =
  "Page only: production outages, payment failures, security incidents, " +
  "or blocked tasks waiting on a human decision. Drop everything else: " +
  "chit-chat, marketing, routine notifications, and status updates.";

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
  /** Signals still being triaged, keyed by dedup key (spec 04, REQ-77). */
  pendingByDedupKey: Map<string, Promise<SignalRecord>>;
};

export const channels = new Map<string, ChannelState>();

export function getOrCreateChannel(channelId: string): ChannelState {
  let ch = channels.get(channelId);
  if (!ch) {
    ch = {
      channelId,
      directive: DEFAULT_DIRECTIVE,
      active: true,
      signals: [],
      clients: new Set(),
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      simulatorRuns: [],
      pendingByDedupKey: new Map(),
    };
    channels.set(channelId, ch);
  }
  return ch;
}

export function touchChannel(ch: ChannelState): void {
  ch.lastActiveAt = Date.now();
}

export function storeSignal(ch: ChannelState, signal: SignalRecord): void {
  ch.signals.push(signal);
  if (ch.signals.length > MAX_SIGNALS_PER_CHANNEL) {
    ch.signals.splice(0, ch.signals.length - MAX_SIGNALS_PER_CHANNEL);
  }
  touchChannel(ch);
}

/** Find a signal in the channel window by dedup key (spec 04, REQ-77). */
export function findByDedupKey(ch: ChannelState, key: string): SignalRecord | undefined {
  return ch.signals.find((s) => s.dedupKey === key);
}

export async function broadcast(ch: ChannelState, event: Record<string, unknown>): Promise<void> {
  for (const send of [...ch.clients]) {
    try {
      await send(event);
    } catch {
      // Dead client — the SSE abort handler removes it; ignore here.
      ch.clients.delete(send);
    }
  }
}

/** Drop channels idle > 6h with no live clients. Runs on a timer. */
export function gcSweep(): number {
  const now = Date.now();
  let dropped = 0;
  for (const [id, ch] of channels) {
    if (ch.clients.size === 0 && now - ch.lastActiveAt > CHANNEL_IDLE_GC_MS) {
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
