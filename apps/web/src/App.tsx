import { useEffect, useRef, useState } from "react";
import { Header } from "./components/Header";
import { PagerUnit, type PagerState, type Telegram } from "./components/PagerUnit";
import { NoiseGraveyard, type DroppedSignal } from "./components/NoiseGraveyard";
import { DirectiveEditor } from "./components/DirectiveEditor";
import { SimulatorPanel } from "./components/SimulatorPanel";
import * as audio from "./lib/audio";

// Day 1 skeleton console: SSE status + raw signal stream + minimal Pager Unit.
// Fine visuals, Web Audio beeps and Document PiP land Day 4–5 (spec 02).

const CHANNEL_ID = "demo";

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
};

type ConnStatus = "connecting" | "open" | "error" | "closed";

export default function App() {
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [logged, setLogged] = useState<Telegram[]>([]);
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
  
  // Timers for SNOOZE and backlight fade
  const snoozeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const pagerUnitRef = useRef<HTMLDivElement>(null);

  // Load sound preference from localStorage on mount
  useEffect(() => {
    const stored = localStorage.getItem("signal99:sound");
    const soundEnabled = stored !== null ? stored === "true" : true;
    setSoundOn(soundEnabled);
    audio.setMuted(!soundEnabled);
  }, []);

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

  // Handle sound toggle
  function handleSoundToggle() {
    const newSoundOn = !soundOn;
    setSoundOn(newSoundOn);
    localStorage.setItem("signal99:sound", String(newSoundOn));
    audio.setMuted(!newSoundOn);
  }

  useEffect(() => {
    const es = new EventSource(`/api/stream/${CHANNEL_ID}`);
    esRef.current = es;

    es.onopen = () => setStatus("open");
    es.onerror = () => setStatus((s) => (s === "open" ? "error" : s));

    es.addEventListener("init", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        signals: SignalRecord[];
        mode: string;
        rules?: { directive: string; active: boolean };
      };
      setSignals([...data.signals].reverse());
      setMode(data.mode);
      if (data.rules) {
        setDirective(data.rules.directive);
      }
      setStatus("open");
    });

    es.addEventListener("signal", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        signal: SignalRecord;
        mode: string;
      };
      setSignals((prev) => [data.signal, ...prev].slice(0, 50));
      setMode(data.mode);
      
      // Handle PASS signal: show on pager and play beep
      if (data.signal.triage.decision === "PASS") {
        const telegram: Telegram = {
          code: data.signal.triage.urgency_code as "911" | "404" | "200" | "001",
          text: data.signal.triage.pager_text,
        };
        setCurrentTelegram(telegram);
        setPagerState("ringing");
        // Play beep once for this code
        audio.beep(telegram.code);
      }
      // DROP signals are silent: do nothing audio-wise
    });

    es.addEventListener("heartbeat", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as { at: string };
      setLastBeat(data.at);
    });

    return () => {
      es.close();
      esRef.current = null;
      setStatus("closed");
    };
  }, []);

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

  // ACK: stop beeper, fade backlight after 5s, mark read, return to standby
  function handleAck() {
    audio.click();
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
    const delay = CHANNEL_ID === "demo" ? 10000 : 15 * 60 * 1000;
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
    if (currentTelegram) {
      setLogged((prev) => [currentTelegram, ...prev]);
    }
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
    };
  }, []);

  async function sendTestSignal() {
    setSendState("sending…");
    try {
      const res = await fetch(`/api/signal/${CHANNEL_ID}`, {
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
    const res = await fetch(`/api/rules/${CHANNEL_ID}`, {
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

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#E6E8EC]">
      <Header
        channelId={CHANNEL_ID}
        mode={mode}
        status={status}
        lastBeat={lastBeat}
        soundOn={soundOn}
        onToggleSound={handleSoundToggle}
        hasGestured={hasGestured}
        onPopOut={() => {
          // Task 9 will implement real PiP window; for now, this is a no-op
          console.log("POP OUT clicked (Task 9 will implement PiP window)");
        }}
      />

      {/* 60/40 split */}
      <main className="grid grid-cols-[60%_40%] gap-px bg-[#22252A]">
        {/* left: switchboard console — raw signal stream */}
        <section className="bg-[#0B0C0E] p-6">
          <h2 className="mb-4 text-xs font-bold tracking-widest text-[#6B7280]">
            SWITCHBOARD CONSOLE
          </h2>

          <DirectiveEditor
            directive={directive}
            onSave={handleSaveDirective}
          />

          <SimulatorPanel channelId={CHANNEL_ID} />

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

          {signals.length === 0 ? (
            <p className="font-mono text-sm text-[#6B7280]">
              No signals yet — send a test signal or POST /api/signal/demo.
            </p>
          ) : (
            <ul className="space-y-2">
              {signals.map((s) => (
                <li
                  key={s.id}
                  className="border border-[#22252A] bg-[#14161A] p-3 font-mono text-xs leading-relaxed"
                >
                  <div className="flex justify-between text-[#6B7280]">
                    <span>
                      {s.id} · {s.source}
                      {s.sender ? ` · ${s.sender}` : ""}
                    </span>
                    <span>{new Date(s.receivedAt).toLocaleTimeString()}</span>
                  </div>
                  <div className="mt-1 break-words text-[#E6E8EC]">{s.content}</div>
                  <div className="mt-1 text-[#6B7280]">
                    triage: {s.triage.decision} {s.triage.urgency_code} ·{" "}
                    {s.triage.pager_text} · {s.triage.reason}
                    {s.triage.triage ? ` [${s.triage.triage}]` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* right: pager unit and noise graveyard */}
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
            />
          </div>
          <NoiseGraveyard
            dropped={droppedSignals}
            logged={logged}
            totalSignals={signals.length}
          />
        </section>
      </main>
    </div>
  );
}
