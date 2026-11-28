// Server-side page state, operator presence and worker events (spec 05,
// REQ-90–98). Kept apart from the channel signal window: pending pages are
// never evicted by the 50-signal cap or by channel GC. Optional persistence
// to SIGNAL99_STATE_FILE (temp file + rename), loaded at boot.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { SignalRecord } from "./store.js";

export type PageState = "ringing" | "acked" | "resolved";
export type Resolution = "done" | "logged";

export type PageRecord = {
  signalId: string;
  channelId: string;
  code: string;
  text: string;
  link?: string;
  source: string;
  receivedAt: string;
  state: PageState;
  ackedAt?: string;
  resolvedAt?: string;
  resolution?: Resolution;
};

export type Presence = { role: "operator"; instance: string; lastSeenAt: string; firstSeenAt: string };
export type WorkerEvent = { kind: "worker-stop"; agent: string; dutyId?: string; status?: string; at: string };

type ChannelPages = {
  pages: Map<string, PageRecord>;
  pendingDedup: Map<string, PendingDedup>;
  operator?: Presence;
  lastWorker?: WorkerEvent;
};

type PendingDedup = { key: string; signalId: string; triage?: SignalRecord["triage"] };

export const MAX_RESOLVED = 50;
export const MAX_PENDING = 500;
export const PRESENCE_FRESH_MS = 45_000;

const store = new Map<string, ChannelPages>();
let stateFile: string | null = null;
let now: () => Date = () => new Date();

/** Test hook. */
export function _setClock(fn: () => Date): void {
  now = fn;
}

export function resetPages(): void {
  store.clear();
}

function ch(channelId: string): ChannelPages {
  let c = store.get(channelId);
  if (!c) {
    c = { pages: new Map(), pendingDedup: new Map() };
    store.set(channelId, c);
  }
  return c;
}

export function isPending(p: PageRecord): boolean {
  return p.state !== "resolved";
}

export function findPendingPageByDedupKey(channelId: string, key: string) {
  const channel = store.get(channelId);
  if (!channel) return undefined;
  for (const entry of channel.pendingDedup.values()) {
    if (entry.key !== key) continue;
    const page = channel.pages.get(entry.signalId);
    if (page && isPending(page)) return { page, triage: entry.triage };
  }
  return undefined;
}

function evict(c: ChannelPages): void {
  const resolved = [...c.pages.values()].filter((p) => !isPending(p)).sort((a, b) => (a.resolvedAt! < b.resolvedAt! ? -1 : 1));
  const pendingCount = c.pages.size - resolved.length;
  let excess = resolved.length - MAX_RESOLVED;
  if (pendingCount + resolved.length > MAX_PENDING + MAX_RESOLVED) excess = Math.max(excess, resolved.length);
  for (let i = 0; i < excess; i++) c.pages.delete(resolved[i]!.signalId);
}

/** REQ-90: called by ingest for PASS signals only. Idempotent per signal id. */
export function createPage(sig: SignalRecord): PageRecord | null {
  if (sig.triage.decision !== "PASS") return null;
  const c = ch(sig.channelId);
  const existing = c.pages.get(sig.id);
  if (existing) return existing;
  const p: PageRecord = {
    signalId: sig.id,
    channelId: sig.channelId,
    code: sig.triage.urgency_code,
    text: sig.triage.pager_text,
    source: sig.source,
    receivedAt: sig.receivedAt,
    state: "ringing",
  };
  if (sig.link) p.link = sig.link;
  c.pages.set(sig.id, p);
  if (sig.dedupKey) c.pendingDedup.set(sig.id, { key: sig.dedupKey, signalId: sig.id, triage: sig.triage });
  evict(c);
  persist();
  return p;
}

export type Transition = { ok: true; page: PageRecord; changed: boolean } | { ok: false; status: 400 | 404; message: string };

/** REQ-91: ringing → acked. Idempotent; never resolves. */
export function ackPage(channelId: string, signalId: string): Transition {
  const p = store.get(channelId)?.pages.get(signalId);
  if (!p) return { ok: false, status: 404, message: "no such page in this channel" };
  if (p.state !== "ringing") return { ok: true, page: p, changed: false };
  p.state = "acked";
  p.ackedAt = now().toISOString();
  persist();
  return { ok: true, page: p, changed: true };
}

/** REQ-91: pending → resolved. First resolution wins. */
export function resolvePage(channelId: string, signalId: string, resolution: unknown): Transition {
  if (resolution !== "done" && resolution !== "logged") {
    return { ok: false, status: 400, message: '`resolution` must be "done" or "logged"' };
  }
  const c = store.get(channelId);
  const p = c?.pages.get(signalId);
  if (!c || !p) return { ok: false, status: 404, message: "no such page in this channel" };
  if (p.state === "resolved") return { ok: true, page: p, changed: false };
  p.state = "resolved";
  p.resolvedAt = now().toISOString();
  p.resolution = resolution;
  c.pendingDedup.delete(signalId);
  evict(c);
  persist();
  return { ok: true, page: p, changed: true };
}

/** REQ-102: resolve pending pages whose link points at one duty's evidence in this channel. */
export function resolveByEvidence(channelId: string, dutyId: string): PageRecord[] {
  const c = store.get(channelId);
  if (!c) return [];
  const prefix = `/evidence/${encodeURIComponent(channelId)}/${dutyId}/`;
  const out: PageRecord[] = [];
  for (const p of c.pages.values()) {
    if (!isPending(p) || !p.link) continue;
    let path: string;
    try {
      path = new URL(p.link).pathname;
    } catch {
      continue;
    }
    if (!path.startsWith(prefix)) continue;
    const r = resolvePage(channelId, p.signalId, "done");
    if (r.ok && r.changed) out.push(r.page);
  }
  return out;
}

export function pagesForDuty(channelId: string, dutyId: string): PageRecord[] {
  const prefix = `/evidence/${encodeURIComponent(channelId)}/${dutyId}/`;
  return listPages(channelId).filter((p) => {
    try {
      return !!p.link && new URL(p.link).pathname.startsWith(prefix);
    } catch {
      return false;
    }
  });
}

/** Pending first (newest first), then resolved (newest first). */
export function listPages(channelId: string): PageRecord[] {
  const all = [...(store.get(channelId)?.pages.values() ?? [])];
  const key = (p: PageRecord) => p.resolvedAt ?? p.receivedAt;
  const pending = all.filter(isPending).sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : -1));
  const resolved = all.filter((p) => !isPending(p)).sort((a, b) => (key(a) < key(b) ? 1 : -1));
  return [...pending, ...resolved];
}

export function getPage(channelId: string, signalId: string): PageRecord | undefined {
  return store.get(channelId)?.pages.get(signalId);
}

export function pendingCount(channelId: string): number {
  return listPages(channelId).filter(isPending).length;
}

// ---------------------------------------------------------------- presence (REQ-98)

export const INSTANCE_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export function touchPresence(channelId: string, instance: string): Presence {
  const c = ch(channelId);
  const t = now().toISOString();
  const prev = c.operator;
  c.operator = { role: "operator", instance, lastSeenAt: t, firstSeenAt: prev && prev.instance === instance ? prev.firstSeenAt : t };
  persist();
  return c.operator;
}

export function recordWorkerEvent(channelId: string, e: Omit<WorkerEvent, "at">): WorkerEvent {
  const c = ch(channelId);
  c.lastWorker = { ...e, at: now().toISOString() };
  persist();
  return c.lastWorker;
}

export type LivenessSnapshot = {
  serverNow: string;
  operator: Presence | null;
  operatorFresh: boolean;
  lastWorker: WorkerEvent | null;
  pending: number;
};

export function liveness(channelId: string): LivenessSnapshot {
  const c = store.get(channelId);
  const t = now();
  const op = c?.operator ?? null;
  return {
    serverNow: t.toISOString(),
    operator: op,
    operatorFresh: !!op && t.getTime() - Date.parse(op.lastSeenAt) <= PRESENCE_FRESH_MS,
    lastWorker: c?.lastWorker ?? null,
    pending: pendingCount(channelId),
  };
}

// ---------------------------------------------------------------- persistence (REQ-93)

type FileShape = { version: 1; channels: Record<string, {
  pages: Array<PageRecord & { dedupKey?: string }>;
  pendingDedup?: PendingDedup[];
  operator?: Presence;
  lastWorker?: WorkerEvent;
}> };

export function configurePersistence(file: string | undefined): void {
  stateFile = file ?? null;
  if (!stateFile || !existsSync(stateFile)) return;
  const data = JSON.parse(readFileSync(stateFile, "utf8")) as FileShape;
  if (data.version !== 1) throw new Error(`unsupported state file version in ${stateFile}`);
  for (const [id, v] of Object.entries(data.channels)) {
    const c = ch(id);
    for (const { dedupKey, ...page } of v.pages) {
      c.pages.set(page.signalId, page);
      // The NAS implementation stored the key on the page without triage metadata.
      if (dedupKey && isPending(page)) {
        c.pendingDedup.set(page.signalId, { key: dedupKey, signalId: page.signalId });
      }
    }
    for (const entry of v.pendingDedup ?? []) {
      const page = c.pages.get(entry.signalId);
      if (page && isPending(page)) c.pendingDedup.set(entry.signalId, entry);
    }
    if (v.operator) c.operator = v.operator;
    if (v.lastWorker) c.lastWorker = v.lastWorker;
  }
}

function persist(): void {
  if (!stateFile) return;
  const out: FileShape = { version: 1, channels: {} };
  for (const [id, c] of store) {
    out.channels[id] = {
      pages: [...c.pages.values()],
      pendingDedup: c.pendingDedup.size ? [...c.pendingDedup.values()] : undefined,
      operator: c.operator,
      lastWorker: c.lastWorker,
    };
  }
  const tmp = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(out));
  renameSync(tmp, stateFile);
}
