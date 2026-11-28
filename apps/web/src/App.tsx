import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Header } from "./components/Header";
import { PagerUnit, type PagerState, type Telegram } from "./components/PagerUnit";
import { NoiseGraveyard, type DroppedSignal } from "./components/NoiseGraveyard";
import { DirectiveEditor } from "./components/DirectiveEditor";
import { SimulatorPanel } from "./components/SimulatorPanel";
import { SignalStream } from "./components/SignalStream";
import * as audio from "./lib/audio";
import * as pip from "./lib/pip";
import {
  alarmStateOf,
  alarmStep,
  computeStandby,
  standbyLines,
  type AlarmState,
  type ServerLiveness,
} from "./lib/liveness";
import { safeEvidenceHref } from "./lib/links";
import { nextHealth, type Health } from "./lib/health";

/** Spec 05 REQ-90: server-side page record. */
export type PageRecord = {
  signalId: string;
  channelId: string;
  code: "911" | "404" | "200" | "001";
  text: string;
  link?: string;
  source: string;
  receivedAt: string;
  state: "ringing" | "acked" | "resolved";
  ackedAt?: string;
  resolvedAt?: string;
  resolution?: "done" | "logged";
};


function upsertPage(list: PageRecord[], p: PageRecord): PageRecord[] {
  const i = list.findIndex((x) => x.signalId === p.signalId);
  if (i === -1) return [p, ...list];
  const next = [...list];
  next[i] = p;
  return next;
}

const toTelegram = (p: PageRecord): Telegram => ({ code: p.code, text: p.text, link: p.link, pageId: p.signalId });

// Day 1 skeleton console: SSE status + raw signal stream + minimal Pager Unit.
// Fine visuals, Web Audio beeps and Document PiP land Day 4–5 (spec 02).

/**
 * Resolve the channel ID from URL parameter, localStorage, or fallback to "demo"
 */
function resolveChannelId(): string {
  // 1. Check URL parameter ?channel=
  const params = new URLSearchParams(window.location.search);
  const urlChannel = params.get("channel");
  if (urlChannel && urlChannel.trim()) {
    return urlChannel.trim();
  }

  // 2. Check localStorage
  const storedChannel = localStorage.getItem("signal99:channel");
  if (storedChannel && storedChannel.trim()) {
    return storedChannel.trim();
  }

  // 3. Default to demo
  return "demo";
}

/**
 * Persist the active channel to localStorage
 */
function persistChannelId(channelId: string): void {
  localStorage.setItem("signal99:channel", channelId);
}

type TriageStub = {
  decision: string;
  urgency_code: string;
  pager_text: string;
  reason: string;
  triage?: string;
};

type SignalRecord = {
  id: string;
  channelId: string;
  source: string;
  sender: string | null;
  content: string;
  receivedAt: string;
  triage: TriageStub;
  link?: string;
};

type ConnStatus = "connecting" | "open" | "error" | "closed";

export default function App() {
  // Channel resolution: URL param → localStorage → "demo"
  const [channelId, setChannelId] = useState<string>(() => resolveChannelId());
  
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  // Spec 05: pages, liveness and health come from the server.
  const [pages, setPages] = useState<PageRecord[]>([]);
  const [live, setLive] = useState<ServerLiveness | null>(null);
  const [liveAt, setLiveAt] = useState<number | null>(null);
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [health, setHealth] = useState<Health | null>(null);
  const alarmRef = useRef<AlarmState>("ok");
  const [lastBeat, setLastBeat] = useState<string | null>(null);
  const [mode, setMode] = useState<string>("?");
  const [directive, setDirective] = useState<string>("");
  const [testContent, setTestContent] = useState(
    "Stripe webhook 504 timeout on prod checkout",
  );
  const [sendState, setSendState] = useState<string>("");
  
  // Pager state machine: standby / ringing / snoozed
  const [pagerState, setPagerState] = useState<PagerState>("standby");
  const [currentTelegram, setCurrentTelegram] = useState<Telegram | null>(null);
  const [elLightMode, setElLightMode] = useState<"green" | "amber">("green");
  
  // Audio and gesture tracking: single source of truth for the entire app
  const [soundOn, setSoundOn] = useState(true);
  const [hasGestured, setHasGestured] = useState(false);
  
  // PiP state
  const [pipWindow, setPipWindow] = useState<pip.PipWindow | null>(null);
  const [pipSupported, setPipSupported] = useState(false);
  
  // Timers for SNOOZE and backlight fade
  const snoozeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectCountRef = useRef<number>(0);
  const pagerUnitRef = useRef<HTMLDivElement>(null);

  // Load sound preference from localStorage on mount
  useEffect(() => {
    const stored = localStorage.getItem("signal99:sound");
    const soundEnabled = stored !== null ? stored === "true" : true;
    setSoundOn(soundEnabled);
    audio.setMuted(!soundEnabled);
    
    // Feature-detect Document PiP support
    setPipSupported(pip.isPipSupported());
  }, []);

  // Persist channel on change
  useEffect(() => {
    persistChannelId(channelId);
  }, [channelId]);

  /**
   * Calculate backoff delay in milliseconds: 1s → 2s → 5s → max 30s
   */
  function getBackoffDelay(attemptCount: number): number {
    const delays = [1000, 2000, 5000, 30000];
    return delays[Math.min(attemptCount, delays.length - 1)];
  }

  /**
   * Connect to SSE with automatic backoff reconnection on drop
   */
  function connectSSE() {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    setStatus("connecting");
    const es = new EventSource(`/api/stream/${channelId}`);
    esRef.current = es;

    es.onopen = () => {
      setStatus("open");
      setLastEventAt(Date.now());
      reconnectCountRef.current = 0; // Reset backoff counter on successful connection
      // REQ-107: the badge follows /api/health, refreshed on every (re)open.
      fetch("/api/health")
        .then((r) => r.json() as Promise<Health>)
        .then(setHealth)
        .catch(() => setHealth(null));
    };

    es.onerror = () => {
      if (esRef.current === es) {
        // Only handle error if this is still the active EventSource
        setStatus("error");
        es.close();
        esRef.current = null;

        // Schedule reconnect with backoff
        const delay = getBackoffDelay(reconnectCountRef.current);
        reconnectCountRef.current += 1;
        reconnectTimerRef.current = setTimeout(() => {
          connectSSE();
        }, delay);
      }
    };

    es.addEventListener("init", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        signals: SignalRecord[];
        mode: string;
        rules?: { directive: string; active: boolean };
        pages?: PageRecord[];
        liveness?: ServerLiveness;
        health?: unknown;
      };
      setHealth((prev) => nextHealth(prev, data));
      setSignals([...data.signals].reverse());
      setMode(data.mode);
      if (data.rules) {
        setDirective(data.rules.directive);
      }
      setStatus("open");
      setLastEventAt(Date.now());
      // REQ-92: restore pager + pending list after refresh or reconnect.
      const ps = data.pages ?? [];
      setPages(ps);
      if (data.liveness) {
        setLive(data.liveness);
        setLiveAt(Date.now());
      }
      const ringing = ps.find((p) => p.state === "ringing");
      if (ringing) {
        setCurrentTelegram(toTelegram(ringing));
        setPagerState((prev) => (prev === "in-pip" ? prev : "ringing"));
      } else {
        setCurrentTelegram(null);
        setPagerState((prev) => (prev === "in-pip" ? prev : "standby"));
      }
    });

    es.addEventListener("page", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { page: PageRecord; liveness?: ServerLiveness };
      setLastEventAt(Date.now());
      setPages((prev) => upsertPage(prev, data.page));
      if (data.liveness) {
        setLive(data.liveness);
        setLiveAt(Date.now());
      }
      // Another tab (or the evidence card) ACKed/resolved the shown page: stop showing it.
      if (data.page.state !== "ringing") {
        setCurrentTelegram((cur) => {
          if (cur?.pageId === data.page.signalId) {
            setPagerState((p) => (p === "in-pip" ? p : "standby"));
            return null;
          }
          return cur;
        });
      }
    });

    es.addEventListener("liveness", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { liveness: ServerLiveness };
      setLastEventAt(Date.now());
      setLive(data.liveness);
      setLiveAt(Date.now());
    });

    es.addEventListener("signal", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        signal: SignalRecord;
        mode: string;
        page?: PageRecord;
        health?: unknown;
      };
      setLastEventAt(Date.now());
      setHealth((prev) => nextHealth(prev, data));
      setSignals((prev) => [data.signal, ...prev].slice(0, 50));
      setMode(data.mode);
      if (data.page) {
        const pg = data.page;
        setPages((prev) => upsertPage(prev, pg));
      }
      
      // Handle PASS signal: show on pager and play beep
      if (data.signal.triage.decision === "PASS") {
        const telegram: Telegram = {
          code: data.signal.triage.urgency_code as "911" | "404" | "200" | "001",
          text: data.signal.triage.pager_text,
          link: data.signal.link,
          pageId: data.page?.signalId,
        };
        setCurrentTelegram(telegram);
        setPagerState("ringing");
        // Play beep once for this code
        audio.beep(telegram.code);
      }
      // DROP signals are silent: do nothing audio-wise
    });

    es.addEventListener("heartbeat", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { at: string; liveness?: ServerLiveness; health?: unknown };
      setLastBeat(data.at);
      setHealth((prev) => nextHealth(prev, data));
      setLastEventAt(Date.now());
      if (data.liveness) {
        setLive(data.liveness);
        setLiveAt(Date.now());
      }
    });
  }

  // Track first user gesture (click or keydown anywhere on page)
  useEffect(() => {
    if (hasGestured) return;

    function handleGesture() {
      setHasGestured(true);
      window.removeEventListener("click", handleGesture);
      window.removeEventListener("keydown", handleGesture);
    }

    window.addEventListener("click", handleGesture);
    window.addEventListener("keydown", handleGesture);

    return () => {
      window.removeEventListener("click", handleGesture);
      window.removeEventListener("keydown", handleGesture);
    };
  }, [hasGestured]);

  // Establish SSE connection whenever channel changes
  useEffect(() => {
    connectSSE();

    return () => {
      if (esRef.current) {
        esRef.current.close();
        esRef.current = null;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      setStatus("closed");
    };
  }, [channelId]);

  // Handle sound toggle
  function handleSoundToggle() {
    const newSoundOn = !soundOn;
    setSoundOn(newSoundOn);
    localStorage.setItem("signal99:sound", String(newSoundOn));
    audio.setMuted(!newSoundOn);
  }

  // Derive dropped signals from signals list (all signals with decision === "DROP")
  const droppedSignals: DroppedSignal[] = signals
    .filter((s) => s.triage.decision === "DROP")
    .map((s) => ({
      id: s.id,
      content: s.content,
      source: s.source,
      reason: s.triage.reason,
      receivedAt: s.receivedAt,
    }));

  // Spec 05 REQ-91: page transitions are POSTs; the server broadcasts the result.
  function postPage(pageId: string | undefined, action: "ack" | "resolve", resolution?: "done" | "logged") {
    if (!pageId) return;
    fetch(`/api/pages/${encodeURIComponent(channelId)}/${encodeURIComponent(pageId)}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(resolution ? { resolution } : {}),
    })
      .then((r) => r.json() as Promise<{ page?: PageRecord }>)
      .then((j) => {
        if (j.page) setPages((prev) => upsertPage(prev, j.page!));
      })
      .catch(() => {
        /* link lost: the standby line shows it; init restores state on reconnect */
      });
  }

  function handleDone(pageId: string) {
    audio.click();
    postPage(pageId, "resolve", "done");
  }

  // ACK: stop beeper, return to standby. The page stays pending on the server
  // (REQ-91). ACK means "seen" only and never accepts a duty (REQ-79, REQ-95).
  function handleAck() {
    audio.click();
    postPage(currentTelegram?.pageId, "ack");
    // Clear any pending snooze timer
    if (snoozeTimerRef.current) {
      clearTimeout(snoozeTimerRef.current);
      snoozeTimerRef.current = null;
    }
    setPagerState("standby");
    // Fade backlight after 5 seconds (optional visual: could also fade immediately)
    // For now, just go to standby immediately
    setCurrentTelegram(null);
  }

  // SNOOZE: silence 15 min (10 s in demo), amber backlight, then re-beep
  function handleSnooze() {
    audio.click();
    if (!currentTelegram) return;
    
    setPagerState("snoozed");
    setElLightMode("amber");
    
    // Clear any pending snooze timer
    if (snoozeTimerRef.current) {
      clearTimeout(snoozeTimerRef.current);
    }
    
    // Wait 15 min (or 10 s in demo), then re-beep and go back to ringing
    const delay = channelId === "demo" ? 10000 : 15 * 60 * 1000;
    snoozeTimerRef.current = setTimeout(() => {
      setPagerState("ringing");
      setElLightMode("green");
      // Re-beep the same telegram
      audio.beep(currentTelegram.code);
      snoozeTimerRef.current = null;
    }, delay);
  }

  // LOG: archive to logged list, return to standby
  function handleLog() {
    audio.click();
    postPage(currentTelegram?.pageId, "resolve", "logged");
    // Clear any pending snooze timer
    if (snoozeTimerRef.current) {
      clearTimeout(snoozeTimerRef.current);
      snoozeTimerRef.current = null;
    }
    setPagerState("standby");
    setCurrentTelegram(null);
    setElLightMode("green");
  }

  // EL LIGHT toggle: green ↔ amber
  function handleElLightToggle() {
    audio.click();
    setElLightMode((prev) => (prev === "green" ? "amber" : "green"));
  }

  // PiP open/close handlers
  async function handlePopOut() {
    if (pipWindow) {
      // Close existing PiP window
      pip.closePipWindow(pipWindow);
      setPipWindow(null);
      setPagerState("standby"); // Return to normal pager state
      return;
    }

    // Open new PiP window
    const newPipWindow = await pip.openPipWindow({ width: 360, height: 300 });
    if (!newPipWindow) {
      return; // PiP unsupported or denied
    }

    setPipWindow(newPipWindow);
    setPagerState("in-pip"); // Switch main pager to mirrored state

    // Set up inline styles in the PiP document so it's self-contained
    setupPipStyles(newPipWindow);

    // Listen for window close event
    newPipWindow.addEventListener("pagehide", () => {
      setPipWindow(null);
      setPagerState("standby"); // Return to normal pager state
    });
  }

  /**
   * Inject design tokens and minimal styles into the PiP document
   * so it doesn't depend on external CSS.
   */
  function setupPipStyles(pipDoc: pip.PipWindow) {
    const style = pipDoc.document.createElement("style");
    style.textContent = `
      * {
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }

      body {
        background-color: #0B0C0E;
        color: #E6E8EC;
        font-family: system-ui, -apple-system, sans-serif;
        font-size: 16px;
        padding: 0;
        margin: 0;
      }

      /* Tailwind-like utilities for the PagerUnit inside PiP */
      .pager-container {
        display: flex;
        flex-direction: column;
        gap: 1rem;
        border-radius: 0;
        background-color: #14161A;
        padding: 1.5rem;
        border: 1px solid #22252A;
        width: 360px;
      }

      .silkscreen {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .silkscreen-text {
        font-family: "Courier New", "IBM Plex Mono", "JetBrains Mono", monospace;
        font-size: 10px;
        letter-spacing: 0.1em;
        color: #6B7280;
      }

      .signal-led {
        display: inline-block;
        height: 0.5rem;
        width: 0.5rem;
        border-radius: 50%;
        transition: all 0.3s ease;
      }

      .lcd-display {
        position: relative;
        overflow: hidden;
        padding: 1rem;
        font-family: "Courier New", "IBM Plex Mono", "JetBrains Mono", monospace;
        font-size: 0.75rem;
        line-height: 1.5;
        min-height: 100px;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        word-wrap: break-word;
        letter-spacing: 0.1em;
        font-weight: 700;
        transition: all 0.5s ease;
      }

      .lamp-and-switch {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .lamp-group {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }

      .lamp-dot {
        display: inline-block;
        height: 0.75rem;
        width: 0.75rem;
        border-radius: 50%;
        border: 1px solid #22252A;
        transition: all 0.3s ease;
      }

      .lamp-label {
        font-family: "Courier New", "IBM Plex Mono", "JetBrains Mono", monospace;
        font-size: 9px;
        letter-spacing: 0.05em;
        color: #6B7280;
      }

      .el-light-btn {
        border: 1px solid #22252A;
        background-color: #0B0C0E;
        padding: 0.25rem 0.5rem;
        font-family: "Courier New", "IBM Plex Mono", "JetBrains Mono", monospace;
        font-size: 9px;
        letter-spacing: 0.05em;
        color: #6B7280;
        cursor: pointer;
        transition: all 0.2s ease;
      }

      .el-light-btn:hover {
        background-color: #1c1f24;
      }

      .el-light-btn:disabled {
        cursor: not-allowed;
        opacity: 0.5;
        background-color: #0B0C0E;
      }

      .keys-row {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 0.5rem;
      }

      .key-btn {
        border: 1px solid #22252A;
        background-color: #0B0C0E;
        padding: 0.5rem;
        font-family: "Courier New", "IBM Plex Mono", "JetBrains Mono", monospace;
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.05em;
        transition: all 0.2s ease;
        cursor: pointer;
      }

      .key-btn:hover:not(:disabled) {
        background-color: #1c1f24;
      }

      .key-btn:active:not(:disabled) {
        background-color: #232729;
      }

      .key-btn:disabled {
        cursor: not-allowed;
        opacity: 0.5;
      }

      .key-btn.enabled {
        color: #E6E8EC;
      }

      .key-btn.disabled {
        color: #6B7280;
      }

      .in-pip-indicator {
        border: 1px solid #22252A;
        background-color: #0B0C0E;
        padding: 0.5rem;
        text-align: center;
        font-family: "Courier New", "IBM Plex Mono", "JetBrains Mono", monospace;
        font-size: 10px;
        letter-spacing: 0.05em;
        color: #6B7280;
      }

      /* Design token values */
      :root {
        --bg: #0B0C0E;
        --card: #14161A;
        --text: #E6E8EC;
        --muted: #6B7280;
        --line: #22252A;
        --dropped: #4B5563;
        --alert-911: #EF4444;
        --lcd-green-off: #1A2B1C;
        --lcd-green-on: #84CC16;
        --lcd-green-ink: #0F1A11;
        --lcd-amber-off: #2B1F10;
        --lcd-amber-on: #F59E0B;
        --lcd-amber-ink: #1C1206;
      }
    `;
    pipDoc.document.head.appendChild(style);
  }

  // Keyboard shortcuts: A = ACK, S = SNOOZE, L = LOG
  // Disabled when focus is in a text field
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Check if focus is in a text input or textarea
      const target = e.target as HTMLElement;
      const isFocusedOnInput =
        target.tagName === "INPUT" || target.tagName === "TEXTAREA";
      if (isFocusedOnInput) return;

      const key = e.key.toUpperCase();
      
      if (key === "A" && pagerState !== "standby" && pagerState !== "in-pip") {
        handleAck();
      } else if (key === "S" && pagerState === "ringing") {
        handleSnooze();
      } else if (key === "L" && pagerState !== "standby" && pagerState !== "in-pip") {
        handleLog();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pagerState, currentTelegram]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (snoozeTimerRef.current) {
        clearTimeout(snoozeTimerRef.current);
      }
      if (fadeTimerRef.current) {
        clearTimeout(fadeTimerRef.current);
      }
      if (pipWindow) {
        try {
          pipWindow.close();
        } catch (err) {
          // Already closed, ignore
        }
      }
    };
  }, [pipWindow]);

  async function sendTestSignal() {
    setSendState("sending…");
    try {
      const res = await fetch(`/api/signal/${channelId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "web-console",
          sender: "operator",
          content: testContent,
        }),
      });
      const body = (await res.json()) as { id?: string; error?: string };
      setSendState(
        res.ok ? `sent ✓ ${body.id ?? ""}` : `failed: ${body.error ?? res.status}`,
      );
    } catch (err) {
      setSendState(`failed: ${String(err)}`);
    }
  }

  async function handleSaveDirective(newDirective: string) {
    const res = await fetch(`/api/rules/${channelId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ directive: newDirective }),
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string; message?: string };
      throw new Error(body.message ?? body.error ?? `HTTP ${res.status}`);
    }
    // Update canonical directive on success
    const data = (await res.json()) as { rules?: { directive: string } };
    if (data.rules) {
      setDirective(data.rules.directive);
    }
  }

  // ---- Spec 05 B: truthful standby (REQ-96–100)
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const pendingPages = pages.filter((p) => p.state !== "resolved");
  const loggedPages = pages.filter((p) => p.resolution === "logged");
  const standby = computeStandby(status === "open", lastEventAt, live, liveAt, nowMs, pendingPages.length);
  const lines = standbyLines(standby);
  const newestPendingHref = safeEvidenceHref(pendingPages[0]?.link);

  // REQ-99: one local beep per transition into LINK LOST / OP STALE.
  useEffect(() => {
    const step = alarmStep(alarmRef.current, alarmStateOf(standby));
    alarmRef.current = step.state;
    if (step.beep && soundOn && hasGestured) audio.beep("404");
  }, [standby.link, standby.op, soundOn, hasGestured]);

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#E6E8EC]">
      <Header
        channelId={channelId}
        mode={mode}
        health={health}
        status={status}
        lastBeat={lastBeat}
        soundOn={soundOn}
        onToggleSound={handleSoundToggle}
        hasGestured={hasGestured}
        pipSupported={pipSupported}
        onPopOut={handlePopOut}
      />

      {/* Responsive layout: 60/40 split above 900px, single column below (Pager first) */}
      <main className="responsive-layout">
        {/* Switchboard console (60% above 900px, second on mobile) */}
        <section className="bg-[#0B0C0E] p-6">
          <h2 className="mb-4 text-xs font-bold tracking-widest text-[#6B7280]">
            SWITCHBOARD CONSOLE
          </h2>

          <DirectiveEditor
            directive={directive}
            onSave={handleSaveDirective}
          />

          <SimulatorPanel channelId={channelId} />

          <h3 className="mb-1 text-xs font-bold tracking-widest text-[#6B7280]">
            TEST SIGNAL SENDER
          </h3>
          <div className="mb-4 flex gap-2">
            <input
              value={testContent}
              onChange={(e) => setTestContent(e.target.value)}
              className="flex-1 rounded-none border border-[#22252A] bg-[#14161A] px-3 py-2 font-mono text-sm text-[#E6E8EC] outline-none focus:border-[#6B7280]"
              placeholder="Signal content…"
            />
            <button
              onClick={sendTestSignal}
              className="border border-[#22252A] bg-[#14161A] px-4 py-2 text-sm font-bold tracking-wide hover:bg-[#1c1f24]"
            >
              SEND TEST SIGNAL
            </button>
          </div>
          {sendState && (
            <p className="mb-4 font-mono text-xs text-[#6B7280]">{sendState}</p>
          )}

          <h3 className="mb-1 text-xs font-bold tracking-widest text-[#6B7280]">
            RAW SIGNAL STREAM
          </h3>
          <SignalStream signals={signals} />
        </section>

        {/* Pager unit and noise graveyard (40% above 900px, first on mobile) */}
        <section className="flex flex-col bg-[#0B0C0E] p-6">
          <h2 className="mb-4 text-xs font-bold tracking-widest text-[#6B7280]">
            THE PAGER UNIT
          </h2>
          <div className="flex justify-center">
            <PagerUnit
              ref={pagerUnitRef}
              telegram={currentTelegram}
              pagerState={pagerState}
              onAck={handleAck}
              onSnooze={handleSnooze}
              onLog={handleLog}
              onElLightToggle={handleElLightToggle}
              elLightMode={elLightMode}
              standbyLines={lines}
              standbyHref={newestPendingHref}
              standbyAlert={standby.link === "lost" ? "link" : standby.op === "stale" ? "op" : null}
            />
          </div>
          <NoiseGraveyard
            dropped={droppedSignals}
            logged={loggedPages.map(toTelegram)}
            pending={pendingPages}
            onDone={handleDone}
            totalSignals={signals.length}
          />
        </section>
      </main>

      {/* PiP portal: render into the PiP document if window is open */}
      {pipWindow && pipWindow.document.body
        ? createPortal(
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                minHeight: "100vh",
                backgroundColor: "#0B0C0E",
                padding: "1rem",
              }}
            >
              <PagerUnit
                telegram={currentTelegram}
                pagerState="ringing" // Always show the pager as ringing state in PiP
                onAck={handleAck}
                onSnooze={handleSnooze}
                onLog={handleLog}
                onElLightToggle={handleElLightToggle}
                elLightMode={elLightMode}
                standbyLines={lines}
                standbyHref={newestPendingHref}
              />
            </div>,
            pipWindow.document.body,
          )
        : null}
    </div>
  );
}
