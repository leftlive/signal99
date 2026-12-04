// Server-side page state, operator presence and worker events (spec 05,
// REQ-90–98). Kept apart from the channel signal window: pending pages are
// never evicted by the 50-signal cap or by channel GC. Optional persistence
// to SIGNAL99_STATE_FILE (temp file + rename), loaded at boot.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { SignalRecord } from "./store.js";
import { CREW_SESSION_TELEGRAM, crewSessionVerdict } from "./crew-session-signal.js";

export type PageState = "ringing" | "acked" | "resolved";
export type Resolution = "done" | "logged";

export type PageRecord = {
  signalId: string;
  channelId: string;
  code: string;
  text: string;
  link?: string;
  source: string;
  crewWatch?: true;
  demonstration?: true;
  receivedAt: string;
  state: PageState;
  ackedAt?: string;
  rangAt?: string;
  ringingAt?: string;
  resolvedAt?: string;
  resolution?: Resolution;
};

export type Presence = { role: "operator"; instance: string; lastSeenAt: string; firstSeenAt: string };
export type WorkerEvent = { kind: "worker-stop"; agent: string; dutyId?: string; status?: string; at: string };

type ChannelPages = {
  pages: Map<string, PageRecord>;
  pendingDedup: Map<string, PendingDedup>;
  muted?: boolean;
  operator?: Presence;
  lastWorker?: WorkerEvent;
};

type PendingDedup = { key: string; signalId: string; triage?: SignalRecord["triage"]; delivery?: SignalRecord["delivery"]; crewWatch?: true };

export const MAX_RESOLVED = 50;
export const MAX_PENDING = 500;
export const PRESENCE_FRESH_MS = 45_000;

const store = new Map<string, ChannelPages>();
let stateFile: string | null = null;
let now: () => Date = () => new Date();
const ringReservations = new Map<string, { token: string; expires: number }>();
const RING_RESERVATION_MS = 8_000;

/** Test hook. */
export function _setClock(fn: () => Date): void {
  now = fn;
}

export function resetPages(): void {
  store.clear();
  ringReservations.clear();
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

export function findPageReceiptByDedupKey(channelId: string, key: string, explicit: boolean, crewWatch = false) {
  const channel = store.get(channelId);
  if (!channel) return undefined;
  for (const entry of channel.pendingDedup.values()) {
    if (entry.key !== key || (entry.crewWatch === true) !== crewWatch) continue;
    // Unmarked NAS v1 pages have no analysis metadata and retain operator retry behavior.
    const delivery = entry.delivery ?? (!entry.triage || entry.triage.mode === "explicit" ? "explicit" : "ordinary");
    if ((delivery === "explicit") !== explicit) continue;
    const page = channel.pages.get(entry.signalId);
    if (entry.delivery === "explicit" || (page && isPending(page))) {
      return { signalId: entry.signalId, page, triage: entry.triage };
    }
  }
  return undefined;
}

function evict(c: ChannelPages): void {
  const resolved = [...c.pages.values()].filter((p) => !isPending(p)).sort((a, b) => (a.resolvedAt! < b.resolvedAt! ? -1 : 1));
  const pendingCount = c.pages.size - resolved.length;
  let excess = Math.max(0, resolved.length - MAX_RESOLVED);
  if (pendingCount + resolved.length > MAX_PENDING + MAX_RESOLVED) excess = Math.max(excess, resolved.length);
  for (const page of resolved.slice(0, excess)) {
    c.pages.delete(page.signalId);
    if (c.pendingDedup.get(page.signalId)?.delivery !== "explicit") c.pendingDedup.delete(page.signalId);
  }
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
    ringingAt: now().toISOString(),
    state: "ringing",
  };
  if (sig.demonstration) p.demonstration = true;
  if (sig.link) p.link = sig.link;
  if (sig.crewWatch) p.crewWatch = true;
  const previousPages = new Map(c.pages);
  const previousDedup = new Map(c.pendingDedup);
  c.pages.set(sig.id, p);
  if (sig.dedupKey) c.pendingDedup.set(sig.id, {
    key: sig.dedupKey, signalId: sig.id, triage: sig.triage, delivery: sig.delivery,
    ...(sig.crewWatch ? { crewWatch: true } : {}),
  });
  evict(c);
  try { persist(); } catch (error) {
    c.pages = previousPages;
    c.pendingDedup = previousDedup;
    throw error;
  }
  return p;
}

export type Transition = { ok: true; page: PageRecord; changed: boolean } | { ok: false; status: 400 | 404; message: string };

export function soundMuted(channelId: string) {
  return store.get(channelId)?.muted ?? false;
}

export function setSoundMuted(channelId: string, muted: boolean) {
  const channel = ch(channelId);
  const previous = channel.muted;
  channel.muted = muted;
  try { persist(); } catch (error) { channel.muted = previous; throw error; }
}

export function claimRing(channelId: string, signalId: string): boolean {
  const token = reserveRing(channelId, signalId);
  return token !== undefined && finishRing(channelId, signalId, token, true);
}

export function reserveRing(channelId: string, signalId: string): string | undefined {
  const page = getPage(channelId, signalId);
  if (!page || page.state !== "ringing" || page.rangAt || soundMuted(channelId)) return;
  const at = now().getTime();
  for (const [key, reservation] of ringReservations) if (reservation.expires <= at) ringReservations.delete(key);
  const key = channelId + "/" + signalId;
  if (ringReservations.has(key)) return;
  const token = randomUUID();
  ringReservations.set(key, { token, expires: at + RING_RESERVATION_MS });
  return token;
}

export function finishRing(channelId: string, signalId: string, token: string, played: boolean): boolean {
  const key = channelId + "/" + signalId;
  if (ringReservations.get(key)?.token !== token) return false;
  const page = getPage(channelId, signalId);
  if (!played || !page || page.state !== "ringing" || page.rangAt) {
    ringReservations.delete(key);
    return true;
  }
  page.rangAt = now().toISOString();
  try { persist(); } catch (error) { delete page.rangAt; throw error; }
  ringReservations.delete(key);
  return true;
}

/** REQ-91: ringing → acked. Idempotent; never resolves. */
export function ackPage(channelId: string, signalId: string): Transition {
  const p = store.get(channelId)?.pages.get(signalId);
  if (!p) return { ok: false, status: 404, message: "no such page in this channel" };
  if (p.state !== "ringing") return { ok: true, page: p, changed: false };
  if (p.demonstration && p.source === "signal99-drill") return resolvePage(channelId, signalId, "logged");
  p.state = "acked";
  p.ackedAt = now().toISOString();
  try { persist(); } catch (error) { p.state = "ringing"; delete p.ackedAt; throw error; }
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
  const previousPages = new Map(c.pages);
  const previousDedup = new Map(c.pendingDedup);
  const resolved: PageRecord = { ...p, state: "resolved", resolvedAt: now().toISOString(), resolution };
  c.pages.set(signalId, resolved);
  if (c.pendingDedup.get(signalId)?.delivery !== "explicit") c.pendingDedup.delete(signalId);
  evict(c);
  try { persist(); } catch (error) {
    c.pages = previousPages;
    c.pendingDedup = previousDedup;
    throw error;
  }
  return { ok: true, page: resolved, changed: true };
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
  const all = [...(store.get(channelId)?.pages.values() ?? [])].reverse();
  const key = (p: PageRecord) => p.resolvedAt ?? p.receivedAt;
  const desc = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);
  const pending = all.filter(isPending).sort((a, b) => desc(a.receivedAt, b.receivedAt));
  const resolved = all.filter((p) => !isPending(p)).sort((a, b) => desc(key(a), key(b)));
  return [...pending, ...resolved];
}

export function getPage(channelId: string, signalId: string): PageRecord | undefined {
  return store.get(channelId)?.pages.get(signalId);
}

export function pendingCount(channelId: string): number {
  return listPages(channelId).filter((page) => !page.demonstration && isPending(page)).length;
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
  muted?: boolean;
  operator?: Presence;
  lastWorker?: WorkerEvent;
}> };

export function configurePersistence(file: string | undefined, isConfirmedWatch: (page: PageRecord) => boolean = () => false): void {
  stateFile = file ?? null;
  if (!stateFile || !existsSync(stateFile)) return;
  const data = JSON.parse(readFileSync(stateFile, "utf8")) as FileShape;
  if (data.version !== 1) throw new Error(`unsupported state file version in ${stateFile}`);
  let migrated = false;
  for (const [id, v] of Object.entries(data.channels)) {
    const c = ch(id);
    const receipts = new Map((v.pendingDedup ?? []).map((receipt) => [receipt.signalId, receipt]));
    for (const { dedupKey, ...page } of v.pages) {
      const receipt = receipts.get(page.signalId);
      const explicit = receipt?.delivery === "explicit" || receipt?.triage?.mode === "explicit";
      if (!explicit && (page.crewWatch || isConfirmedWatch(page))) {
        migrated ||= page.crewWatch !== true || page.text !== CREW_SESSION_TELEGRAM;
        page.text = CREW_SESSION_TELEGRAM;
        page.crewWatch = true;
      }
      c.pages.set(page.signalId, page);
      // The NAS implementation stored the key on the page without triage metadata.
      if (dedupKey && isPending(page)) {
        c.pendingDedup.set(page.signalId, {
          key: dedupKey, signalId: page.signalId,
          ...(page.crewWatch ? { crewWatch: true, delivery: "ordinary" } : {}),
        });
      }
    }
    for (const entry of v.pendingDedup ?? []) {
      const page = c.pages.get(entry.signalId);
      if (entry.delivery !== "explicit" && (!page || !isPending(page))) continue;
      let triage = entry.triage;
      if (triage && page?.crewWatch) {
        const safe = crewSessionVerdict(triage);
        migrated ||= safe.reason !== triage.reason || safe.pager_text !== triage.pager_text;
        triage = safe;
      }
      const restored = triage?.decision === "PASS" && !["kiro", "claude", "codex", "explicit"].includes(triage.mode)
        ? { ...triage, mode: "recorded" as const } : triage;
      migrated ||= page?.crewWatch === true && (entry.crewWatch !== true || entry.delivery !== "ordinary");
      c.pendingDedup.set(entry.signalId, {
        ...entry, triage: restored, ...(page?.crewWatch ? { crewWatch: true, delivery: "ordinary" } : {}),
      });
    }
    if (typeof v.muted === "boolean") c.muted = v.muted;
    if (v.operator) c.operator = v.operator;
    if (v.lastWorker) c.lastWorker = v.lastWorker;
  }
  if (migrated) persist();
}

function persist(): void {
  if (!stateFile) return;
  const out: FileShape = { version: 1, channels: {} };
  for (const [id, c] of store) {
    out.channels[id] = {
      pages: [...c.pages.values()],
      pendingDedup: c.pendingDedup.size ? [...c.pendingDedup.values()] : undefined,
      muted: c.muted,
      operator: c.operator,
      lastWorker: c.lastWorker,
    };
  }
  const tmp = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  renameSync(tmp, stateFile);
}
