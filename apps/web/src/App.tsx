import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { triageBadge } from "./components/Header";
import * as audio from "./lib/audio";
import { actions, asset, idleFrame, startDan } from "./lib/danMotion";
import { channelOf, evidenceOf, type PagerPage } from "./lib/pagerModel";
import { closePipWindow, isPipSupported, openPipWindow, type PipWindow } from "./lib/pip";
import { useTransmitter, type Rules, type Signal } from "./lib/useTransmitter";
import "./v4.css";

const presets = [
  { label: "Deep work", detent: "DEEP", directive: "Page on production outages (911), blocked Kiro gates (404), and verified builds (200). Auto-retry flaky CI once when authorized. Hold status checks and PR nits." },
  { label: "Release", detent: "RELEASE", directive: "Page deployment milestones (200), migration gates (404), and production regressions (911). Hold non-release reviews and drop general chat." },
  { label: "On-call", detent: "ON-CALL", directive: "Page only production outages (911) and direct human escalations (001). Hold completions and routine checks until shift handoff." },
  { label: "After hours", directive: "Page only fatal production outages (911). Hold engineering tasks until 09:00 shift start and drop routine noise." },
];
const detents = presets.slice(0, 3);
const directiveNote = "AI triage uses this directive. Local fallback uses fixed keyword rules.";
const testStripHeight = 84;

function readShiftBackup(key: string): Rules | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof saved?.directive === "string" && typeof saved.active === "boolean") return saved;
  } catch {
    // Storage may be unavailable in this browser.
  }
}

const quickFills = [
  ["Boss ping", "Boss asking for status"],
  ["Stripe 504", "Stripe 504 timeout"],
  ["PR #42 green", "PR #42 tests green"],
];
const pageActions = { "911": "emergency911", "404": "blocked404", "200": "page200", "001": "page200" } as const;
const rfArcs = ["M10 9 Q18 18 10 27", "M16 5 Q26 18 16 31", "M22 2 Q34 18 22 34"];
const sampleContent = "Slug fix complete: tests green";
const scaleOf = (showTests: boolean) => Math.max(0.75, Math.min(innerWidth / 1280, (innerHeight - (showTests ? testStripHeight : 0)) / 720));

function Lamp({ label, value, tone, blink = false, testId }: { label: string; value: string; tone: string; blink?: boolean; testId?: string }) {
  return <div className="status-led-row">
    <span className="led-left"><span className={`hw-led${blink ? " blink" : ""}`} data-state={tone} />{label}</span>
    <span className="led-val" data-testid={testId}>{value}</span>
  </div>;
}

function Module({ label, meta, children }: { label: string; meta: string; children: ReactNode }) {
  return <div className="hw-module" aria-label={label}>
    <div className="hw-mod-label"><span>{label}</span><span className="hw-mod-meta">{meta}</span></div>
    {children}
  </div>;
}

function pageStatus(page?: PagerPage) {
  if (!page) return "";
  if (page.state === "acked") return "ACKED · PENDING";
  if (page.state === "resolved") return page.resolution === "logged" ? "LOGGED" : "DONE";
  return "RINGING";
}

async function postJson<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
  return data as T;
}

export default function App() {
  const query = new URLSearchParams(location.search);
  const channel = channelOf(location.search);
  const demo = query.get("demo") === "1" && channel === "demo";
  const diag = query.get("diag") === "1";
  const [stage, setStage] = useState(query.get("stage") === "1");
  const showTests = !stage && query.get("console") !== "1" && query.get("embed") !== "1";
  const [scale, setScale] = useState(() => scaleOf(showTests));
  const backupKey = `signal99:shift-backup:v1:${channel}`;
  const [backup, setBackup] = useState(() => readShiftBackup(backupKey));
  const [overlay, setOverlay] = useState<"shift" | "connect" | "ledger" | "decision" | "worker" | "diag">();
  const [draft, setDraft] = useState("");
  const [directiveDraft, setDirectiveDraft] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [sendStatus, setSendStatus] = useState("");
  const [shiftStatus, setShiftStatus] = useState("");
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sound, setSound] = useState(false);
  const [pipWindow, setPipWindow] = useState<PipWindow | null>(null);
  const receiverSrc = `/pager?ch=${channel}&embed=1`;
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const [frame, setFrame] = useState(idleFrame);
  const [pulse, setPulse] = useState<{ code: PagerPage["code"]; key: number }>();
  const [previewStep, setPreviewStep] = useState<number>();
  const motion = useRef<ReturnType<typeof startDan> | null>(null);
  const soundRef = useRef(false);
  const shiftButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const pulseKey = useRef(0);

  const receiveSignal = useCallback((signal: Signal) => {
    setSelectedId(signal.id);
    if (signal.triage.decision === "DROP") {
      motion.current?.animate("drop");
      return;
    }
    const code = signal.triage.urgency_code;
    motion.current?.animate(pageActions[code]);
    setPulse({ code, key: ++pulseKey.current });
    if (soundRef.current) audio.beep(code);
  }, []);
  const { signals, pages, rules, setRules, health, standby, worker } = useTransmitter(channel, receiveSignal);
  const pageById = new Map(pages.map((page) => [page.signalId, page]));
  const selected = signals.find((signal) => signal.id === selectedId) ?? signals[0];
  const selectedPage = selected ? pageById.get(selected.id) : undefined;
  const evidence = evidenceOf(selectedPage, channel, location.origin);
  const workerEvidence = worker?.dutyId && pages.find((page) => {
    const href = evidenceOf(page, channel, location.origin);
    return href && new URL(href).pathname.startsWith(`/evidence/${channel}/${worker.dutyId}/`);
  });
  const workerHref = workerEvidence ? evidenceOf(workerEvidence, channel, location.origin) : null;
  const linkOk = standby.link === "ok";
  const mode = health ? triageBadge(health, "") : "—";
  const currentPreset = presets.findIndex((preset) => preset.directive === rules?.directive);
  const selectedPreset = rules?.active && currentPreset < detents.length ? currentPreset : -1;
  const shiftPosition = selectedPreset >= 0 ? `POS ${selectedPreset + 1}`
    : !rules ? "—" : !rules.active ? "INACTIVE" : currentPreset === 3 ? "AFTER HOURS" : "CUSTOM";
  const shiftNote = !health ? "Awaiting triage status" : mode === "AI" ? "AI triage uses the shift directive."
    : "Local fallback uses fixed keyword rules.";
  const sentCount = signals.filter((signal) => signal.triage.decision === "PASS").length;
  const sourceLabel = (signal: Signal) => signal.source === "demo/sample" ? "SIMULATED INPUT" : signal.source;
  const title = selected?.triage.decision === "PASS" ? `PAGE ${selected.triage.urgency_code}` : selected ? "DROP" : "STANDBY";
  const latency = selected ? latencies[selected.id] : undefined;
  const workerLamp = /^(done|ok|pass(ed)?|success)$/i.test(worker?.status ?? "") ? "green"
    : /^(check-failed|fail(ed)?|blocked|error)$/i.test(worker?.status ?? "") ? "red" : "muted";

  useEffect(() => {
    motion.current = startDan(setFrame);
    return () => {
      motion.current?.stop();
      motion.current = null;
    };
  }, []);

  useEffect(() => {
    const resize = () => setScale(scaleOf(showTests));
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [showTests]);

  useEffect(() => {
    motion.current?.setFault(!linkOk ? "lost" : standby.op === "stale" ? "stale" : undefined);
  }, [linkOk, standby.op]);

  useEffect(() => {
    if (!pulse) return;
    const timeout = setTimeout(() => setPulse(undefined), 1500);
    return () => clearTimeout(timeout);
  }, [pulse]);

  useEffect(() => {
    if (previewStep === undefined) return;
    motion.current?.preview(actions[previewStep]);
    const timer = setTimeout(() => setPreviewStep(previewStep + 1 < actions.length ? previewStep + 1 : undefined), 1800);
    return () => clearTimeout(timer);
  }, [previewStep]);

  useEffect(() => {
    if (!overlay) {
      previousFocus.current?.focus();
      previousFocus.current = null;
      return;
    }
    close.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOverlay(undefined);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [overlay]);

  function open(menu: typeof overlay) {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOverlay(menu);
  }

  function setStageMode(enabled: boolean) {
    const url = new URL(location.href);
    if (enabled) url.searchParams.set("stage", "1");
    else url.searchParams.delete("stage");
    history.replaceState(null, "", url);
    setStage(enabled);
    setPreviewStep(undefined);
  }

  function toggleSound() {
    soundRef.current = !soundRef.current;
    audio.setMuted(!soundRef.current);
    setSound(soundRef.current);
  }

  async function togglePip() {
    if (pipWindow) {
      closePipWindow(pipWindow);
      return;
    }
    const popup = await openPipWindow({ width: 320, height: 220 });
    if (!popup) return;
    popup.document.title = "SIGNAL-99 receiver";
    popup.document.body.style.cssText = "margin:0;background:#0b0c0e";
    const receiver = popup.document.createElement("iframe");
    receiver.title = "SIGNAL-99 receiver";
    receiver.src = new URL(receiverSrc, location.origin).href;
    receiver.style.cssText = "display:block;border:0;width:100vw;height:100vh";
    popup.document.body.append(receiver);
    setPipWindow(popup);
    popup.addEventListener("pagehide", () => setPipWindow(null), { once: true });
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    if (!content || sending || !linkOk) return;
    setSending(true);
    setSendStatus("Sending…");
    const started = performance.now();
    try {
      const result = await postJson<{ id: string }>(`/api/signal/${channel}`, {
        source: demo ? "demo/sample" : "teletype/manual",
        sender: "operator",
        content,
        ...(demo && content === sampleContent ? { link: new URL("/evidence/demo/slug-fix-sample/", location.origin).href } : {}),
      });
      const elapsed = Math.round(performance.now() - started);
      setLatencies((prev) => Object.fromEntries([...Object.entries(prev), [result.id, elapsed]].slice(-50)));
      setDraft("");
      setSendStatus(`Sent · ${result.id}`);
    } catch (error) {
      setSendStatus(`Send failed · ${String(error)}`);
    } finally {
      setSending(false);
    }
  }

  function editShift(directive: string) {
    setDirectiveDraft(directive);
    setShiftStatus("");
    open("shift");
  }

  function selectDetent(index: number) {
    if (!rules || !linkOk || saving || selectedPreset === index) return;
    if (soundRef.current) audio.click();
    if (selectedPreset < 0) editShift(detents[index].directive);
    else void saveShift(detents[index].directive, true);
  }

  async function saveShift(directive: string, active: boolean) {
    if (saving || !linkOk || !rules || !directive.trim()) return;
    setSaving(true);
    setShiftStatus("");
    try {
      const url = `/api/rules/${channel}`;
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { rules: current } = await response.json() as { rules: Rules };
      if (current.directive !== rules.directive || current.active !== rules.active) {
        setRules(current);
        setShiftStatus("Channel directive changed. Review the current shift and try again.");
        return;
      }
      if (selectedPreset < 0 && (current.directive !== directive || current.active !== active)) {
        try {
          localStorage.setItem(backupKey, JSON.stringify(current));
          setBackup(current);
        } catch {
          setShiftStatus("Browser storage is unavailable. The current directive was kept.");
          return;
        }
      }
      const { rules: updated } = await postJson<{ rules: Rules }>(url, { directive, active });
      setRules(updated);
      setOverlay(undefined);
    } catch (error) {
      setShiftStatus(`Shift update failed · ${String(error)}`);
    } finally {
      setSaving(false);
    }
  }

  const webhook = new URL(`/api/signal/${channel}`, location.origin).href;
  const curl = `curl -X POST '${webhook}' -H 'Content-Type: application/json' \\\n  -d '{"source":"webhook","content":"PR #42 tests green"}'`;

  return <main className={`v4${scale === 0.75 ? " allow-pan" : ""}`} data-stage={stage ? "1" : "0"}>
    {stage && <div className="stage-bar" aria-label="Stage timeline controls">
      <button className="stage-btn primary" onClick={() => setPreviewStep(0)} disabled={previewStep !== undefined}>Play simulated sprite timeline</button>
      <button className="stage-btn" onClick={() => setPreviewStep(undefined)} disabled={previewStep === undefined}>Stop</button>
      <div className="stage-progress-track" aria-hidden="true"><div className="stage-progress-fill" style={{ width: `${previewStep === undefined ? 0 : (previewStep + 1) / actions.length * 100}%` }} /></div>
      <span className="tabular">{previewStep === undefined ? "READY" : `PREVIEW · ${actions[previewStep].toUpperCase()}`}</span>
      <button className="stage-btn" onClick={() => setStageMode(false)}>Exit stage</button>
    </div>}
    <div className="viewport-shell">
      <div className="canvas-16x9" id="canvas-16x9" style={{ transform: `scale(${scale})` }}>
        <div className="bench-topbar"><nav className="corner-utils" aria-label="Instrument utilities">
          <button className="util-btn util-primary" onClick={() => editShift(rules?.directive ?? presets[0].directive)}>Start shift</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" onClick={() => open("connect")}>Connect</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" aria-pressed={sound} onClick={toggleSound}>{sound ? "Sound" : "Muted"}</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" onClick={() => setStageMode(true)}>Stage</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" onClick={() => open("ledger")}>Ledger</button>
          {isPipSupported() && <><span className="util-sep" aria-hidden="true" />
            <button className="util-btn" aria-pressed={!!pipWindow} onClick={() => void togglePip()}>PiP</button></>}
        </nav></div>
        <div className="bench-row">
          <section className="tx-chassis" aria-label="SIGNAL-99 Server Transmitter">
            {["tl", "tr", "bl", "br"].map((corner) => <span key={corner} className={`screw ${corner}`} aria-hidden="true" />)}
            <div className="tx-antenna-assembly" data-tx-tone={pulse?.code ?? "none"} data-broken={!linkOk} aria-hidden="true">
              {["mount-plate", "collar", "rod", "mast", "mast-ring", "tip"].map((part) => <div key={part} className={`ant-${part}`} />)}
            </div>
            <div className="tx-nameplate">
              <div className="tx-brand-group"><h1 className="tx-brand">SIGNAL-99</h1><span className="tx-model-tag">TX-01 // SERVER TRANSMITTER</span></div>
              <div className="tx-freq-tag tabular">
                <span title={channel}>CH: {channel.toUpperCase().slice(0, 12)}</span>
                <span>152.480 MHz</span>
                <span>{demo ? "SAMPLE DEMO" : "LIVE WEBHOOK"}</span>
              </div>
            </div>
            <div className="crt-bezel">
              <div className="crt-screen">
                <aside className="crt-incoming" aria-label="Incoming signal wire" inert={!!overlay}>
                  <div className="crt-strip-head"><span>INCOMING</span><span className="crt-strip-count tabular">{signals.length} {signals.length === 1 ? "signal" : "signals"}</span></div>
                  <div className="incoming-feed">
                    {!signals.length && <p className="wire-empty">{linkOk ? "Awaiting webhook signals." : "Connecting to the carrier…"}</p>}
                    {signals.map((signal) => {
                      const passed = signal.triage.decision === "PASS";
                      return <button key={signal.id} className={`in-row${selected?.id === signal.id ? " selected" : ""}`}
                        data-outcome={passed ? "PAGE" : "DROP"} data-signal-id={signal.id} onClick={() => setSelectedId(signal.id)}>
                        <span className="in-tag">{passed ? signal.triage.urgency_code : "DROP"}</span>
                        <span className="in-body">
                          <span className="in-meta"><span>{sourceLabel(signal)}</span><time className="tabular" dateTime={signal.receivedAt}>{signal.receivedAt.slice(11, 16)}Z</time></span>
                          <span className="in-text">{signal.content}</span>
                          {pageById.has(signal.id) && <span className="in-meta">{pageStatus(pageById.get(signal.id))}</span>}
                        </span>
                      </button>;
                    })}
                  </div>
                </aside>
                <div className="crt-exchange" aria-label="The Exchange" inert={!!overlay}>
                  <div className="exchange-head">
                    <div className="exchange-head-left">THE EXCHANGE</div>
                    {diag && <button className="ov-btn" onClick={() => open("diag")}>DIAG · {frame.action.toUpperCase()}</button>}
                  </div>
                  <div className="dan-stage-wrap">
                    <div className="dan-stage" data-dan-action={frame.action}>
                      <div className="dan-sprite-viewport"><img className={`dan-sprite-img${frame.action === "idle" ? "" : " is-strip"}`}
                        src={asset(frame.file)} alt="Dead-Line Dan, pixel switchboard operator" draggable={false} style={{ transform: `translate3d(-${frame.index * 20}%, 0, 0)` }} /></div>
                      <div className="chalkboard-layer"><img className="chalkboard-img" src={asset("blank-chalkboard.png")} alt="" draggable={false} /></div>
                    </div>
                    {previewStep !== undefined && <div className="stage-cue show">SIMULATED MOTION</div>}
                  </div>
                  <button className="decision-line-bar" onClick={() => open("decision")} disabled={!selected}>
                    <span className="dec-badge" data-tone={selected?.triage.decision === "PASS" ? selected.triage.urgency_code : "neutral"}>{title}</span>
                    <span className="dec-summary">{selected?.triage.reason ?? "Waiting for an incoming signal"}</span>
                    <span className="dec-mode-lat tabular">{selected ? selected.triage.mode === "llm" ? "AI" : "RULE" : "—"}{latency !== undefined ? ` · ${latency}ms RTT` : ""}</span>
                  </button>
                </div>
                {overlay && <section className="crt-overlay open" role="dialog" aria-labelledby="menu-title">
                  <div className="crt-ov-head"><span id="menu-title">{{ shift: "Start shift", connect: "Connect source", ledger: "Evidence ledger", decision: "Triage decision", worker: "Kiro session", diag: "Sprite diagnostics" }[overlay]}</span>
                    <button className="crt-ov-close" ref={close} onClick={() => setOverlay(undefined)}>CLOSE [ESC]</button></div>
                  <div className="crt-ov-body">
                    {overlay === "shift" && <form className="ov-box" onSubmit={(event) => { event.preventDefault(); void saveShift(directiveDraft.trim(), true); }}>
                      <label className="ov-label" htmlFor="directive">Shift directive</label>
                      <select aria-label="Load shift preset" className="ov-select" value={presets.find((item) => item.directive === directiveDraft)?.label ?? ""} onChange={(event) => setDirectiveDraft(presets.find((item) => item.label === event.target.value)?.directive ?? directiveDraft)}>
                        <option value="" disabled>Custom directive</option>{presets.map((item) => <option key={item.label}>{item.label}</option>)}
                      </select>
                      <textarea id="directive" rows={4} value={directiveDraft} onChange={(event) => setDirectiveDraft(event.target.value)} />
                      <p className="ov-note">{directiveNote}</p>
                      {rules && selectedPreset < 0 && (directiveDraft.trim() !== rules.directive || !rules.active) && <p className="ov-note">
                        Activating this shift saves the current {shiftPosition.toLowerCase()} directive in this browser for this channel.
                      </p>}
                      <button className="ov-btn primary" disabled={!linkOk || !rules || saving || !directiveDraft.trim()}>Activate shift</button>
                      {backup && <div className="shift-backup">
                        <details><summary>Previous channel directive{backup.active ? "" : " (inactive)"}</summary><p>{backup.directive}</p></details>
                        <button className="ov-btn" type="button" disabled={!linkOk || !rules || saving || (backup.directive === rules.directive && backup.active === rules.active)}
                          onClick={() => void saveShift(backup.directive, backup.active)}>Restore previous directive</button>
                      </div>}
                      <p role="status">{shiftStatus}</p>
                    </form>}
                    {overlay === "connect" && <div className="ov-grid-2">
                      <div className="ov-box"><h2 className="ov-label">HTTP webhook</h2><pre className="ov-code">{curl}</pre><Copy text={curl} /></div>
                      <div className="ov-box"><h2 className="ov-label">Kiro MCP</h2><p>Point the signal99 MCP server at this server and channel. Call <code>page_user</code> to send a one-way page.</p>
                        <pre className="ov-code">{`SIGNAL99_WEBHOOK_URL=${webhook}`}</pre><Copy text={`SIGNAL99_WEBHOOK_URL=${webhook}`} /></div>
                    </div>}
                    {overlay === "ledger" && <div className="ov-box">
                      {demo ? <p>Sample evidence is simulated. Page events and ACKs use the local server. No HMAC verification is claimed for the fixture.</p>
                        : <p>Open a duty’s evidence card to inspect its recorded ledger. The duty CLI verifies the HMAC chain when reading the duty status.</p>}
                      {!demo && <pre className="ov-code">node packages/duty/dist/cli.js status --duty &lt;id&gt;</pre>}
                      {evidence && <a className="ov-btn" href={evidence} target="_blank" rel="noopener noreferrer">Open evidence</a>}
                    </div>}
                    {overlay === "decision" && selected && <div className="ov-box">
                      <h2 className="ov-label">{title} · {sourceLabel(selected)}</h2>
                      <p className="ov-prose">{selected.content}</p><p className="ov-note">{selected.triage.reason}</p>
                      <p className="ov-note tabular">{selected.id} · {pageStatus(selectedPage) || "NO PAGE"}</p>
                      {evidence && <a className="ov-btn" href={evidence} target="_blank" rel="noopener noreferrer">Open evidence</a>}
                    </div>}
                    {overlay === "worker" && worker && <div className="ov-box">
                      <h2 className="ov-label">{worker.agent} · {worker.status ?? "Stopped"}</h2>
                      <p>{worker.dutyId ?? "No linked duty"} · {worker.at}</p>
                      {workerHref && <a className="ov-btn" href={workerHref} target="_blank" rel="noopener noreferrer">Open evidence</a>}
                    </div>}
                    {overlay === "diag" && <div className="ov-box"><p>Simulated sprite poses. The receiver continues to show server pages.</p>
                      {actions.map((action) => <button key={action} className="ov-btn" onClick={() => { setOverlay(undefined); motion.current?.animate(action); }}>{action}</button>)}
                    </div>}
                  </div>
                </section>}
              </div>
            </div>
            <div className="deck-seam" aria-hidden="true" />
            <div className="hw-deck" aria-label="Hardware control deck">
              <Module label="STATUS" meta="TX-01"><div className="status-led-stack">
                <Lamp label="LINK" value={linkOk ? "OK" : "LOST"} tone={linkOk ? "green" : "red"} blink={!linkOk} />
                <Lamp label="OP" value={standby.op === "fresh" ? "ACTIVE" : standby.op.toUpperCase()} tone={standby.op === "fresh" ? "green" : standby.op === "stale" ? "amber" : "muted"} blink={standby.op === "stale"} />
                <Lamp label="RULE/AI" value={mode} tone={mode === "AI" ? "green" : mode === "AI ERR" ? "amber" : "muted"} testId="triage-badge" />
              </div></Module>
              <Module label="KIRO SESSIONS" meta={worker ? "1" : "0"}>
                <div className="kiro-lamp-bank">{worker && <button className="kiro-lamp-btn" title={worker.agent} onClick={() => open("worker")}><span className="hw-led" data-state={workerLamp} /><span className="kiro-lamp-name">{worker.agent}</span></button>}</div>
                <p className="kiro-lamp-hint">{worker ? "Latest worker stop" : "Awaiting worker events"}</p>
              </Module>
              <Module label="SHIFT" meta={shiftPosition}>
                <div className="shift-selector" role="radiogroup" aria-label="Shift preset" aria-describedby="shift-note"
                  aria-disabled={!linkOk || !rules || saving} data-position={selectedPreset}>
                  <div className="shift-groove" aria-hidden="true"><span className="shift-knob" /></div>
                  {detents.map((item, index) => <button key={item.label} className="shift-detent" type="button" role="radio"
                    aria-checked={selectedPreset === index} tabIndex={index === Math.max(0, selectedPreset) ? 0 : -1}
                    ref={(button) => { shiftButtons.current[index] = button; }} onClick={() => selectDetent(index)}
                    onKeyDown={(event) => {
                      const offset = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
                      if (offset === undefined) return;
                      event.preventDefault();
                      if (!linkOk || !rules || saving) return;
                      const next = (index + offset + detents.length) % detents.length;
                      shiftButtons.current[next]?.focus();
                      selectDetent(next);
                    }}>{item.detent}</button>)}
                </div>
                <p id="shift-note" className="shift-detent-note" role="status" title={shiftStatus || shiftNote}>{shiftStatus || shiftNote}</p>
              </Module>
            </div>
          </section>
          <div className="rf-corridor" aria-hidden="true">
            <div key={pulse?.key ?? 0} className={`rf-wave-stage${pulse ? " tx-active" : ""}`} data-tone={pulse?.code}>
              {rfArcs.map((path, index) => <div key={path} className={`rf-arc rf-arc-${index + 1}`}><svg viewBox="0 0 36 36"><path d={path} /></svg></div>)}
            </div>
            <div className="rf-carrier-line" /><div className="rf-carrier-label" data-broken={!linkOk}>RF TX<br />1-WAY</div>
          </div>
          <aside className="rx-slot" aria-label="Receiver slot">
            <div className="rx-slot-head"><span className="rx-slot-title">RECEIVER · /pager</span></div>
            <iframe className="rx-embed" title="SIGNAL-99 receiver" src={receiverSrc} inert={!!overlay} />
          </aside>
        </div>
        <footer className="stats-footer" aria-label="Shift statistics">
          <div className="stats-line tabular">
            <span>handled <span className="stat-num">{pages.filter((page) => page.resolution === "done").length}</span></span><span className="stat-sep">·</span>
            <span>pending <span className="stat-num">{standby.pending}</span></span><span className="stat-sep">·</span>
            <span>buried <span className="stat-num">{signals.length - sentCount}</span></span><span className="stat-sep">·</span>
            <span>paged <span className="stat-num">{sentCount}</span></span><span className="stat-sep">·</span>
            <button className="ledger-link-btn" onClick={() => open("ledger")}>{demo ? "Sample evidence" : "Evidence ledger"}</button>
          </div>
          <span className="stats-right-tag tabular">{diag ? `1280x720 · ${scale.toFixed(2)}x` : "40-CHAR · ONE-WAY"}</span>
        </footer>
      </div>
    </div>
    {showTests && <section className="judge-strip" aria-labelledby="judge-title" inert={!!overlay}
      style={{ width: `${1232 * scale}px`, height: `${testStripHeight}px` }}>
      <div className="judge-meta">
        <h2 id="judge-title">JUDGE TEST · TELETYPE</h2>
        <p>{demo ? "Simulated input" : "Manual input"} · CH {channel}</p>
      </div>
      <div className="judge-input">
        <form className="tt-form" onSubmit={send}>
          <input className="tt-input" ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} disabled={!linkOk || sending}
            placeholder="Type a signal, press Enter" aria-label="Teletype signal input" autoComplete="off" />
          <button className="tt-send-btn" disabled={!linkOk || !draft.trim() || sending}>SEND</button>
        </form>
        <p className="judge-result" role="status">{sendStatus}</p>
      </div>
      <div className="teletype-pills" role="group" aria-label="Test signal presets">
        {(demo ? [...quickFills.slice(0, 2), ["Sample 200", sampleContent]] : quickFills).map(([label, value]) =>
          <button key={label} className="tt-pill" disabled={!linkOk || sending} onClick={() => { setDraft(value); input.current?.focus(); }} title={value}>{label}</button>)}
      </div>
    </section>}
  </main>;
}

function Copy({ text }: { text: string }) {
  const [status, setStatus] = useState("Copy");
  return <button className="ov-btn" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setStatus("Copied"); }
    catch { setStatus("Copy unavailable"); }
  }}>{status}</button>;
}
