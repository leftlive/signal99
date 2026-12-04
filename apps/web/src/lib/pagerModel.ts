/**
 * Shared /pager receiver logic (item #23). Pure, no DOM. Used by PagerApp,
 * which is the one receiver document for the judge page (iframe, embed=1),
 * a standalone browser tab, and the Mac WKWebView (Spec 06 bridge).
 */
import { safeEvidenceHref } from "./links";

export type PageState = "ringing" | "acked" | "resolved";
export type PagerPage = {
  signalId: string;
  channelId: string;
  code: "911" | "404" | "200" | "001";
  text: string;
  link?: string;
  source: string;
  receivedAt: string;
  state: PageState;
  ackedAt?: string;
  demonstration?: true;
  resolution?: "done" | "logged";
};

/**
 * Who owns sound and writes:
 *  - native: Mac WKWebView (window.webkit.messageHandlers.signal99). Native rings,
 *    alarms, snoozes and POSTs (Spec 06 REQ-116–118). The page never plays audio.
 *  - embed:  iframe inside the judge console (?embed=1). The console already beeps,
 *    so the receiver is silent; ACK/LOG POST directly.
 *  - web:    standalone tab. Web Audio after a gesture; ACK/LOG POST directly.
 */
export type Host = "native" | "embed" | "web";

export function hostOf(search: string, hasNativeBridge: boolean): Host {
  if (hasNativeBridge) return "native";
  return new URLSearchParams(search).get("embed") === "1" ? "embed" : "web";
}

export function channelLabel(channel: string): string {
  return channel === "demo" ? "Default channel" : channel;
}

export const CHANNEL_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** `?ch=` (Spec 06) or `?channel=` (console); invalid → "demo". */
export function channelOf(search: string): string {
  const q = new URLSearchParams(search);
  const c = (q.get("ch") ?? q.get("channel") ?? "").trim();
  return CHANNEL_RE.test(c) ? c : "demo";
}

function compareNewestFirst(a: PagerPage, b: PagerPage): number {
  if (a.receivedAt !== b.receivedAt) return a.receivedAt < b.receivedAt ? 1 : -1;
  return 0;
}

export function pendingPages(pages: PagerPage[]): PagerPage[] {
  return pages.filter((p) => p.state !== "resolved").sort(compareNewestFirst);
}

/**
 * Server lifecycle is one-way: ringing -> acked -> resolved (spec 05, pages.ts).
 * A late or reordered update (an old POST response, a `signal` event after a
 * `page` event, another host's stale view) must never move a page backwards,
 * and `resolved` is terminal.
 */
const RANK: Record<PageState, number> = { ringing: 0, acked: 1, resolved: 2 };

export function mergePage(prev: PagerPage | undefined, next: PagerPage): PagerPage {
  if (!prev) return next;
  return RANK[next.state] < RANK[prev.state] ? prev : next;
}

export function upsert(list: PagerPage[], p: PagerPage): PagerPage[] {
  const i = list.findIndex((x) => x.signalId === p.signalId);
  if (i === -1) return [p, ...list];
  const next = [...list];
  next[i] = mergePage(list[i], p);
  return next;
}

/** `init` is the server snapshot; it replaces the list but cannot regress a page we already saw advance. */
export function applyInit(prev: PagerPage[], snapshot: PagerPage[]): PagerPage[] {
  const byId = new Map(prev.map((p) => [p.signalId, p]));
  return snapshot.map((p) => mergePage(byId.get(p.signalId), p));
}

/** Key availability from the authoritative state only. */
export const canAck = (p: PagerPage | undefined): p is PagerPage => p?.state === "ringing";
export const canSnooze = canAck;
export const canLog = (p: PagerPage | undefined): p is PagerPage => !!p && p.state !== "resolved";

/** Keep the cursor on the same page when the list changes; clamp otherwise. */
export function cursorAfter(prevId: string | null, pending: PagerPage[]): number {
  if (pending.length === 0) return 0;
  const i = prevId ? pending.findIndex((p) => p.signalId === prevId) : -1;
  return i === -1 ? 0 : i;
}

export type PagerViewState = {
  pages: PagerPage[];
  cursorId: string | null;
  initialized: boolean;
};

export function initialPagerState(): PagerViewState {
  return { pages: [], cursorId: null, initialized: false };
}

/**
 * Apply a single incoming page update (SSE `signal` / `page`, or ACK/LOG response).
 * A brand-new ringing page immediately takes the LCD focus even if the user was
 * browsing or parked on an older ringing/acked page. State transitions on an
 * existing page (ACK/LOG) keep the current cursor.
 */
export function receivePage(state: PagerViewState, incoming: PagerPage): PagerViewState {
  const prev = state.pages.find((p) => p.signalId === incoming.signalId);
  const pages = upsert(state.pages, incoming);
  const isNewRinging = !prev && incoming.state === "ringing";
  return {
    ...state,
    pages,
    cursorId: isNewRinging ? incoming.signalId : state.cursorId,
  };
}

/**
 * Apply an SSE `init` snapshot.
 * First init keeps default cursor (newest pending, index 0).
 * Reconnect init focuses the newest brand-new ringing page if any arrived while
 * disconnected; otherwise it keeps the user's current cursor untouched.
 */
export function receiveInit(state: PagerViewState, snapshot: PagerPage[]): PagerViewState {
  const prevIds = new Set(state.pages.map((p) => p.signalId));
  const pages = applyInit(state.pages, snapshot);
  let cursorId = state.cursorId;
  if (state.initialized) {
    const newlyRinging = pendingPages(pages.filter((p) => !prevIds.has(p.signalId) && p.state === "ringing"));
    if (newlyRinging.length > 0) cursorId = newlyRinging[0]!.signalId;
  }
  return { pages, cursorId, initialized: true };
}

/** Manual memory browse (< / >) moves the cursor across pending pages. */
export function browseCursor(state: PagerViewState, step: number): PagerViewState {
  const pending = pendingPages(state.pages);
  if (pending.length < 2) return state;
  const idx = cursorAfter(state.cursorId, pending);
  const nextIdx = (idx + step + pending.length) % pending.length;
  return { ...state, cursorId: pending[nextIdx]!.signalId };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Same scheme and port, and the same host; loopback names count as one host (the duty CLI writes localhost). */
export function sameServer(a: URL, b: URL): boolean {
  if (a.protocol !== b.protocol || a.port !== b.port) return false;
  const ha = a.hostname.toLowerCase();
  const hb = b.hostname.toLowerCase();
  return ha === hb || (LOOPBACK.has(ha) && LOOPBACK.has(hb));
}

/**
 * Evidence entry only when it is usable: a safe http(s) link, and for
 * /evidence/ links the path must be under this channel (spec 04 REQ-82) and on
 * this receiver's own server (item #23 review; same rule as the Mac shell).
 * `pageOrigin` is `location.origin`.
 */
export function evidenceOf(p: PagerPage | undefined, channel: string, pageOrigin: string): string | null {
  const href = safeEvidenceHref(p?.link);
  if (!href) return null;
  const url = new URL(href);
  const parts = url.pathname.split("/");
  if (parts[1] === "evidence") {
    if (decodeURIComponent(parts[2] ?? "") !== channel) return null;
    let origin: URL;
    try {
      origin = new URL(pageOrigin);
    } catch {
      return null;
    }
    if (!sameServer(url, origin)) return null;
  }
  return href;
}

export function crewReceiptOf(page: PagerPage | undefined, channel: string): string | undefined {
  if (!page || page.channelId !== channel || !CHANNEL_RE.test(channel) || !/^sig_[a-z0-9]+_\d+$/.test(page.signalId)) return undefined;
  return `/crew/receipt/${encodeURIComponent(channel)}/${encodeURIComponent(page.signalId)}`;
}

/** The Crew chat a session-watch page points at, if any. */
export function crewSessionKeyOf(page: PagerPage | undefined): string | null {
  if (page?.source !== "crew-session" || !page.link) return null;
  try {
    const key = new URL(page.link).searchParams.get("sid");
    return key && /^[A-Za-z0-9._:-]{1,193}$/.test(key) ? key : null;
  } catch { return null; }
}

/** A page rings once, when first seen as ringing (not on every re-render or reconnect). */
export function newRings(seen: Set<string>, pages: PagerPage[]): PagerPage[] {
  const out: PagerPage[] = [];
  for (const p of pages) {
    if (seen.has(p.signalId)) continue;
    seen.add(p.signalId);
    if (p.state === "ringing") out.push(p);
  }
  return out;
}

export function lcdText(p: PagerPage): string {
  const t = String(p.text)
    .toUpperCase()
    .replace(/[^A-Z0-9 \-/:().]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 36);
  return `${p.code} ${t}`;
}

/** SNOOZE is local and only meaningful while the server still says ringing. */
export function isSnoozed(p: PagerPage | undefined, snoozedUntil: number | undefined, nowMs: number): boolean {
  return p?.state === "ringing" && !!snoozedUntil && snoozedUntil > nowMs;
}

export function stateLabel(p: PagerPage, snoozedUntil: number | undefined, nowMs: number): string {
  if (isSnoozed(p, snoozedUntil, nowMs)) return "SNOOZED";
  return p.state === "acked" ? "ACKED - PENDING" : "RINGING";
}

export function snoozeMs(channel: string): number {
  return channel === "demo" ? 10_000 : 15 * 60_000;
}
