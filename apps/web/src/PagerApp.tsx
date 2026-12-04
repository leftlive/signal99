/**
 * /pager: the shared D1 receiver (item #23). Same document in three hosts:
 *  - judge console iframe (?embed=1): silent, POSTs directly
 *  - standalone tab: Web Audio after a gesture, POSTs directly
 *  - Mac WKWebView (Spec 06): posts ack/snooze/log/openEvidence; native rings and POSTs
 * One-way: no text input anywhere (pager-protocol Zero-Reply).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import * as audio from "./lib/audio";
import { computeStandby, fmtAge, type ServerLiveness } from "./lib/liveness";
import {
  browseCursor,
  canAck,
  canLog,
  canSnooze,
  channelLabel,
  channelOf,
  cursorAfter,
  evidenceOf,
  crewReceiptOf,
  hostOf,
  initialPagerState,
  isSnoozed as snoozedNow,
  lcdText,
  newRings,
  pendingPages,
  receiveInit,
  receivePage,
  snoozeMs,
  stateLabel,
  type PagerPage,
  type PagerViewState,
} from "./lib/pagerModel";
import { crewChannelLabel } from "../../../crew-app/channel.mjs";
import PagerD1 from "./components/PagerD1";

type NativeBridge = { postMessage: (m: unknown) => void };
type BridgeMsg =
  | { type: "ack" | "snooze" | "log"; signalId: string }
  | { type: "openEvidence"; url: string };

function nativeBridge(): NativeBridge | null {
  const w = window as unknown as { webkit?: { messageHandlers?: { signal99?: NativeBridge } } };
  return w.webkit?.messageHandlers?.signal99 ?? null;
}

const BACKOFF = [1000, 2000, 5000, 10_000, 30_000];

type DesktopReceiver = { prefix: string; channel: string; webOrigin: string };

export default function PagerApp({ desktop }: { desktop?: DesktopReceiver } = {}) {
  const bridge = useMemo(nativeBridge, []);
  const host = desktop ? "embed" : hostOf(location.search, bridge !== null);
  const channel = desktop?.channel ?? channelOf(location.search);
  const prefix = desktop?.prefix ?? "";

  const [view, setView] = useState<PagerViewState>(initialPagerState);
  const { pages, cursorId } = view;
  const [sseOpen, setSseOpen] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const [live, setLive] = useState<ServerLiveness | null>(null);
  const [liveAt, setLiveAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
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

  // The native shell and Crew background take their own server ring claims.
  useEffect(() => {
    for (const page of newRings(seenRef.current, pages)) {
      if (host === "web" && gestured.current) void audio.ringOnce("", channel, page.signalId, page.code);
    }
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
      es = new EventSource(`${prefix}/api/stream/${encodeURIComponent(channel)}`);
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
        const d = JSON.parse((ev as MessageEvent).data) as { pages?: PagerPage[]; liveness?: ServerLiveness; muted?: boolean; health?: unknown };
        if (typeof d.muted === "boolean") audio.setMuted(d.muted);
        setView((prev) => receiveInit(prev, d.pages ?? [])); // REQ-92: pending survives refresh and reconnect
        seenLive(d.liveness);
      });
      es.addEventListener("sound", (event) => audio.setMuted(JSON.parse(event.data).muted));
      es.addEventListener("page", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data) as { page: PagerPage; liveness?: ServerLiveness };
        setView((prev) => receivePage(prev, d.page));
        seenLive(d.liveness);
      });
      es.addEventListener("signal", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data) as { page?: PagerPage; health?: unknown };
        if (d.page) {
          const p = d.page;
          setView((prev) => receivePage(prev, p));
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
  }, [channel, prefix]);

  const pending = pendingPages(pages);
  const idx = cursorAfter(cursorId, pending);
  const cur: PagerPage | undefined = pending[idx];
  const standby = computeStandby(sseOpen, lastEventAt, live, liveAt, now, pending.length);
  const params = new URLSearchParams(location.search);
  const crew = host !== "native" && (desktop || location.hostname === "signal99.apps.localhost" || params.get("host") === "crew");
  const desktopPanel = crew && params.get("desktop") === "1";
  const evidence = crew ? null : evidenceOf(cur, channel, location.origin);
  const sandbox = host !== "native" && new URLSearchParams(location.search).get("sandbox") === "1";
  const receipt = crew ? crewReceiptOf(cur, channel) : sandbox && cur?.source === "showcase/sandbox"
    ? `/showcase/receipt/${encodeURIComponent(channel)}/${encodeURIComponent(cur.signalId)}`
    : undefined;
  const isSnoozed = cur ? snoozedNow(cur, snoozed[cur.signalId], now) : false;
  const ringing = cur?.state === "ringing" && !isSnoozed;

  function clearSnooze(id: string) {
    const t = snoozeTimers.current.get(id);
    if (t) clearTimeout(t);
    snoozeTimers.current.delete(id);
    setSnoozed(({ [id]: _drop, ...rest }) => rest);
  }

  function postPage(id: string, action: "ack" | "resolve", resolution?: "logged") {
    fetch(`${prefix}/api/pages/${encodeURIComponent(channel)}/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(resolution ? { resolution } : {}),
    })
      .then((r) => r.json() as Promise<{ page?: PagerPage }>)
      .then((j) => {
        if (j.page) {
          const p = j.page;
          setView((prev) => receivePage(prev, p));
        }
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
        if (host === "web" && gestured.current && still?.state === "ringing") void audio.ringOnce("", channel, id, code);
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
    setView((prev) => browseCursor(prev, step));
  }

  const op = crew ? "DAN ON DUTY" :
    standby.op === "fresh" ? `OP ${fmtAge(standby.opAgeSec)}` : standby.op === "none" ? "OP NONE" : standby.op === "stale" ? "OP STALE" : "OP ?";
  const lcdMode = cur ? (cur.code === "404" || isSnoozed ? "amber" : "lit") : "off";

  const evidenceControl = evidence ? (
    host === "native" ? (
      <button className="rx-btn ev" onClick={() => post({ type: "openEvidence", url: evidence })} data-testid="evidence">
        EVIDENCE
      </button>
    ) : (
      <a className="rx-btn ev" href={evidence} target="_blank" rel="noopener noreferrer" data-testid="evidence">
        EVIDENCE
      </a>
    )
  ) : receipt ? (
    <a className="rx-btn ev" href={desktop ? new URL(receipt, desktop.webOrigin).href : receipt} target={desktopPanel ? "_self" : "_blank"} rel="noopener noreferrer"
      data-testid={crew ? "crew-receipt" : "sandbox-receipt"}>
      RECEIPT
    </a>
  ) : (
    <span className="rx-btn ev off" aria-hidden="true">{crew ? "ONE-WAY" : "NO EVIDENCE"}</span>
  );

  return (
    <PagerD1
      shell={{ className: "rx", "data-host": host, "data-channel": channel, "data-sandbox": sandbox || undefined }}
      lcd={{ "data-testid": "lcd", "data-code": cur?.code }}
      mode={lcdMode}
      ringing={ringing}
      link={standby.link === "ok" ? { label: "LINK", tone: "ok" } : { label: "LINK LOST", tone: "bad" }}
      operator={{ label: op, tone: cur?.code === "911" && ringing ? "red" : standby.op === "fresh" ? "ok" : standby.op === "stale" ? "warn" : "dim" }}
      text={cur ? lcdText(cur) : "STANDBY"}
      state={cur ? <span data-testid="state">{stateLabel(cur, snoozed[cur.signalId], now)}</span>
        : standby.link === "ok" ? "NO PENDING PAGES" : "RECONNECTING"}
      position={cur ? <>{cur.demonstration && <>TEST · </>}{crew && <>{crewChannelLabel(channel).toUpperCase()} · </>}{idx + 1}/{pending.length}</>
        : <span title={channel}>{crew ? crewChannelLabel(channel).toUpperCase() : channel === "demo" ? channelLabel(channel) : `CH ${channel}`}</span>}
      pending={`PENDING ${pending.filter((page) => !page.demonstration).length}`}
      evidence={evidenceControl}
      actions={{
        prev: pending.length >= 2 ? () => browse(-1) : undefined,
        next: pending.length >= 2 ? () => browse(1) : undefined,
        ack: canAck(cur) ? onAck : undefined,
        snooze: canSnooze(cur) ? onSnooze : undefined,
        log: canLog(cur) ? onLog : undefined,
      }}
    />
  );
}
