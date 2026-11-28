/**
 * /pager: the one 320x220 receiver (item #23). Same document in three hosts:
 *  - judge console iframe (?embed=1): silent, POSTs directly
 *  - standalone tab: Web Audio after a gesture, POSTs directly
 *  - Mac WKWebView (Spec 06): posts ack/snooze/log/openEvidence; native rings and POSTs
 * One-way: no text input anywhere (pager-protocol Zero-Reply).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import * as audio from "./lib/audio";
import { computeStandby, fmtAge, type ServerLiveness } from "./lib/liveness";
import {
  applyInit,
  canAck,
  canLog,
  canSnooze,
  channelOf,
  cursorAfter,
  evidenceOf,
  hostOf,
  isSnoozed as snoozedNow,
  lcdText,
  newRings,
  pendingPages,
  snoozeMs,
  stateLabel,
  upsert,
  type PagerPage,
} from "./lib/pagerModel";
import "./pager.css";

type NativeBridge = { postMessage: (m: unknown) => void };
type BridgeMsg =
  | { type: "ack" | "snooze" | "log"; signalId: string }
  | { type: "openEvidence"; url: string };

function nativeBridge(): NativeBridge | null {
  const w = window as unknown as { webkit?: { messageHandlers?: { signal99?: NativeBridge } } };
  return w.webkit?.messageHandlers?.signal99 ?? null;
}

const BACKOFF = [1000, 2000, 5000, 10_000, 30_000];

export default function PagerApp() {
  const bridge = useMemo(nativeBridge, []);
  const host = useMemo(() => hostOf(location.search, bridge !== null), [bridge]);
  const channel = useMemo(() => channelOf(location.search), []);

  const [pages, setPages] = useState<PagerPage[]>([]);
  const [sseOpen, setSseOpen] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const [live, setLive] = useState<ServerLiveness | null>(null);
  const [liveAt, setLiveAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [snoozed, setSnoozed] = useState<Record<string, number>>({});
  const seenRef = useRef(new Set<string>());
  const gestured = useRef(false);
  const snoozeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pagesRef = useRef<PagerPage[]>([]);
  pagesRef.current = pages;

  // Native refuses bridge messages without the generation it injected in
  // nativeReady (item #23 review), so a document from an older settings apply can't act.
  const post = (m: BridgeMsg) => {
    const gen = (window as unknown as { __signal99Native?: { generation?: unknown } }).__signal99Native?.generation;
    if (typeof gen !== "number") return;
    bridge?.postMessage({ ...m, gen });
  };

  function ring(code: string) {
    // native: the Mac shell rings from its own SSE for new signals only (never on
    // init), so the page posts no `ring` at all; one owner, no double ring.
    // embed: the console beeps; the receiver stays silent.
    if (host === "web" && gestured.current) audio.beep(code);
  }

  // Ring once per page id, outside the state updater (StrictMode-safe).
  useEffect(() => {
    for (const p of newRings(seenRef.current, pages)) ring(p.code);
    // Another host (Mac, console, evidence card) ACKed or resolved it: a local
    // snooze must not re-ring a page the server no longer calls ringing.
    for (const p of pages) if (p.state !== "ringing" && snoozeTimers.current.has(p.signalId)) clearSnooze(p.signalId);
  }, [pages]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const mark = () => {
      gestured.current = true;
    };
    window.addEventListener("pointerdown", mark);
    window.addEventListener("keydown", mark);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.removeEventListener("pointerdown", mark);
      window.removeEventListener("keydown", mark);
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const seenLive = (l?: ServerLiveness) => {
      setLastEventAt(Date.now());
      if (l) {
        setLive(l);
        setLiveAt(Date.now());
      }
    };
    const connect = () => {
      es = new EventSource(`/api/stream/${encodeURIComponent(channel)}`);
      es.onopen = () => {
        tries = 0;
        setSseOpen(true);
        setLastEventAt(Date.now());
      };
      es.onerror = () => {
        es?.close();
        setSseOpen(false);
        if (closed) return;
        timer = setTimeout(connect, BACKOFF[Math.min(tries++, BACKOFF.length - 1)]);
      };
      es.addEventListener("init", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data) as { pages?: PagerPage[]; liveness?: ServerLiveness };
        setPages((prev) => applyInit(prev, d.pages ?? [])); // REQ-92: pending survives refresh and reconnect
        seenLive(d.liveness);
      });
      es.addEventListener("page", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data) as { page: PagerPage; liveness?: ServerLiveness };
        setPages((prev) => upsert(prev, d.page));
        seenLive(d.liveness);
      });
      es.addEventListener("signal", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data) as { page?: PagerPage };
        if (d.page) {
          const p = d.page;
          setPages((prev) => upsert(prev, p));
        }
        seenLive();
      });
      for (const t of ["liveness", "heartbeat"]) {
        es.addEventListener(t, (ev) => {
          const d = JSON.parse((ev as MessageEvent).data) as { liveness?: ServerLiveness };
          seenLive(d.liveness);
        });
      }
    };
    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      es?.close();
    };
  }, [channel]);

  const pending = pendingPages(pages);
  const idx = cursorAfter(cursorId, pending);
  const cur: PagerPage | undefined = pending[idx];
  const standby = computeStandby(sseOpen, lastEventAt, live, liveAt, now, pending.length);
  const evidence = evidenceOf(cur, channel, location.origin);
  const isSnoozed = cur ? snoozedNow(cur, snoozed[cur.signalId], now) : false;
  const ringing = cur?.state === "ringing" && !isSnoozed;

  function clearSnooze(id: string) {
    const t = snoozeTimers.current.get(id);
    if (t) clearTimeout(t);
    snoozeTimers.current.delete(id);
    setSnoozed(({ [id]: _drop, ...rest }) => rest);
  }

  function postPage(id: string, action: "ack" | "resolve", resolution?: "logged") {
    fetch(`/api/pages/${encodeURIComponent(channel)}/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(resolution ? { resolution } : {}),
    })
      .then((r) => r.json() as Promise<{ page?: PagerPage }>)
      .then((j) => {
        if (j.page) setPages((prev) => upsert(prev, j.page!));
      })
      .catch(() => {
        /* link lost shows on the status row; init restores state on reconnect */
      });
  }

  function key() {
    if (host !== "native") audio.click();
  }

  function onAck() {
    if (!canAck(cur)) return;
    key();
    clearSnooze(cur.signalId);
    if (host === "native") post({ type: "ack", signalId: cur.signalId });
    else postPage(cur.signalId, "ack");
  }

  function onSnooze() {
    if (!canSnooze(cur)) return;
    key();
    const id = cur.signalId;
    const code = cur.code;
    const ms = snoozeMs(channel);
    if (host === "native") post({ type: "snooze", signalId: id }); // native owns the re-ring timer
    clearSnooze(id);
    setSnoozed((s) => ({ ...s, [id]: Date.now() + ms }));
    snoozeTimers.current.set(
      id,
      setTimeout(() => {
        snoozeTimers.current.delete(id);
        setSnoozed(({ [id]: _drop, ...rest }) => rest);
        // Re-ring only if the server still says ringing (no ACK/LOG elsewhere meanwhile).
        const still = pagesRef.current.find((p) => p.signalId === id);
        if (host === "web" && gestured.current && still?.state === "ringing") audio.beep(code);
      }, ms),
    );
  }

  function onLog() {
    if (!canLog(cur)) return;
    key();
    clearSnooze(cur.signalId);
    if (host === "native") post({ type: "log", signalId: cur.signalId });
    else postPage(cur.signalId, "resolve", "logged");
  }

  function browse(step: number) {
    if (pending.length < 2) return;
    key();
    const n = (idx + step + pending.length) % pending.length;
    setCursorId(pending[n].signalId);
  }

  const op =
    standby.op === "fresh" ? `OP ${fmtAge(standby.opAgeSec)}` : standby.op === "none" ? "OP NONE" : standby.op === "stale" ? "OP STALE" : "OP ?";
  const lcdMode = cur ? (cur.code === "404" || isSnoozed ? "amber" : "lit") : "off";

  return (
    <div className="rx" data-host={host} data-channel={channel}>
      <div className="rx-top">
        <span className="rx-model">S-99 RX / VHF 152.48</span>
        <span className="rx-lamps">
          <span className={`rx-lamp ${standby.link === "ok" ? "ok" : "bad"}`} title="link" />
          <span data-testid="link">{standby.link === "ok" ? "LINK" : "LOST"}</span>
          <span className={`rx-lamp ${standby.op === "fresh" ? "ok" : standby.op === "stale" ? "warn" : "dim"}`} title="operator" />
          <span data-testid="op">{op}</span>
          <span className={`rx-lamp ${cur?.code === "911" && ringing ? "red" : "dim"}`} title="911" />
        </span>
      </div>

      <div className={`rx-lcd ${lcdMode}${ringing ? " ringing" : ""}`} data-testid="lcd">
        {cur ? (
          <>
            <div className="rx-lcd-text">{lcdText(cur)}</div>
            <div className="rx-lcd-foot">
              <span data-testid="state">{stateLabel(cur, snoozed[cur.signalId], now)}</span>
              <span>
                {idx + 1}/{pending.length}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="rx-lcd-text">STANDBY</div>
            <div className="rx-lcd-foot">
              <span>{standby.link === "ok" ? "NO PENDING PAGES" : "RECONNECTING"}</span>
              <span>CH {channel.toUpperCase().slice(0, 12)}</span>
            </div>
          </>
        )}
      </div>

      <div className="rx-nav">
        <button className="rx-btn sm" onClick={() => browse(-1)} disabled={pending.length < 2} aria-label="previous page">
          {"<"}
        </button>
        <span className="rx-pending" data-testid="pending">
          PENDING {pending.length}
        </span>
        {evidence ? (
          host === "native" ? (
            <button className="rx-btn ev" onClick={() => post({ type: "openEvidence", url: evidence })} data-testid="evidence">
              EVIDENCE
            </button>
          ) : (
            <a className="rx-btn ev" href={evidence} target="_blank" rel="noopener noreferrer" data-testid="evidence">
              EVIDENCE
            </a>
          )
        ) : (
          <span className="rx-btn ev off" aria-hidden="true">
            NO EVIDENCE
          </span>
        )}
        <button className="rx-btn sm" onClick={() => browse(1)} disabled={pending.length < 2} aria-label="next page">
          {">"}
        </button>
      </div>

      <div className="rx-keys">
        <button className="rx-btn key" onClick={onAck} disabled={!canAck(cur)} data-testid="ack">
          ACK
        </button>
        <button className="rx-btn key" onClick={onSnooze} disabled={!canSnooze(cur)} data-testid="snooze">
          SNOOZE
        </button>
        <button className="rx-btn key" onClick={onLog} disabled={!canLog(cur)} data-testid="log">
          LOG
        </button>
      </div>
    </div>
  );
}
