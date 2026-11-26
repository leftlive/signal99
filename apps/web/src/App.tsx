import { useEffect, useRef, useState } from "react";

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
  const [lastBeat, setLastBeat] = useState<string | null>(null);
  const [mode, setMode] = useState<string>("?");
  const [testContent, setTestContent] = useState(
    "Stripe webhook 504 timeout on prod checkout",
  );
  const [sendState, setSendState] = useState<string>("");
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    const es = new EventSource(`/api/stream/${CHANNEL_ID}`);
    esRef.current = es;

    es.onopen = () => setStatus("open");
    es.onerror = () => setStatus((s) => (s === "open" ? "error" : s));

    es.addEventListener("init", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        signals: SignalRecord[];
        mode: string;
      };
      setSignals([...data.signals].reverse());
      setMode(data.mode);
      setStatus("open");
    });

    es.addEventListener("signal", (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        signal: SignalRecord;
        mode: string;
      };
      setSignals((prev) => [data.signal, ...prev].slice(0, 50));
      setMode(data.mode);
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

  const last = signals[0];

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

  const dot =
    status === "open"
      ? "bg-[#84CC16]"
      : status === "connecting"
        ? "bg-[#F59E0B]"
        : "bg-[#EF4444]";

  return (
    <div className="min-h-screen bg-[#0B0C0E] text-[#E6E8EC]">
      {/* header */}
      <header className="flex items-center justify-between border-b border-[#22252A] px-6 py-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-lg font-bold tracking-widest">SIGNAL-99</h1>
          <span className="font-mono text-xs text-[#6B7280]">
            AI PAGING DESK · CH {CHANNEL_ID.toUpperCase()} · MODE {mode.toUpperCase()}
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono text-xs text-[#6B7280]">
          <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
          SSE {status.toUpperCase()}
          {lastBeat && <span>· ♥ {new Date(lastBeat).toLocaleTimeString()}</span>}
        </div>
      </header>

      {/* 60/40 split */}
      <main className="grid grid-cols-[60%_40%] gap-px bg-[#22252A]">
        {/* left: switchboard console — raw signal stream */}
        <section className="bg-[#0B0C0E] p-6">
          <h2 className="mb-1 text-xs font-bold tracking-widest text-[#6B7280]">
            SWITCHBOARD — RAW SIGNAL STREAM
          </h2>
          <p className="mb-4 font-mono text-xs text-[#6B7280]">
            Day 2–3: live triage — PASS/DROP + urgency code + one-line reason per signal.
          </p>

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

        {/* right: pager unit placeholder */}
        <section className="flex flex-col items-center bg-[#0B0C0E] p-6">
          <h2 className="mb-4 self-start text-xs font-bold tracking-widest text-[#6B7280]">
            THE PAGER UNIT
          </h2>
          <div className="w-72 border border-[#22252A] bg-[#14161A] p-4">
            <div className="mb-2 flex items-center justify-between font-mono text-[10px] tracking-widest text-[#6B7280]">
              <span>MODEL S-99 · VHF 152.48MHz</span>
              <span className="inline-block h-2 w-2 rounded-full bg-[#EF4444]" />
            </div>
            <div className="flex min-h-24 items-center justify-center bg-[#1A2B1C] p-4 text-center font-mono text-sm leading-relaxed text-[#9EE44A]">
              {last ? (
                <>
                  {last.triage.urgency_code} {last.triage.pager_text}
                </>
              ) : (
                "STANDBY // FOCUS FIREWALL ACTIVE"
              )}
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {["ACK", "SNOOZE", "LOG"].map((k) => (
                <button
                  key={k}
                  disabled
                  title="Day 4–5: physical key state machine"
                  className="cursor-not-allowed border border-[#22252A] bg-[#0B0C0E] py-2 font-mono text-xs font-bold tracking-widest text-[#6B7280]"
                >
                  {k}
                </button>
              ))}
            </div>
            <p className="mt-3 text-center font-mono text-[10px] text-[#6B7280]">
              Day 1 placeholder — dot-matrix LCD, beeps &amp; PiP land Day 4–5.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
