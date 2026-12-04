import { PAGER_WINDOW_SIZE } from "./components/PagerD1";
import DanSprite from "./components/DanSprite";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Chalkboard, { pageBoardEntries } from "./components/Chalkboard";
import { triageBadge } from "./components/Header";
import * as audio from "./lib/audio";
import { actions, idleStage, stageCaption, startDan, watchDanVisibility, type DanAction } from "./lib/danMotion";
import { channelLabel, channelOf, crewReceiptOf, evidenceOf, type PagerPage } from "./lib/pagerModel";
import { closePipWindow, isPipSupported, openPipWindow, type PipWindow } from "./lib/pip";
import { useTransmitter, type Rules, type Signal } from "./lib/useTransmitter";
import { triageClientName } from "./lib/health";
import "./v4.css";

import { crewChannelLabel } from "../../../crew-app/channel.mjs";
import { shiftPresets as presets, shiftPresetIndex } from "../../server/src/shift-presets";

const detents = presets.slice(0, 3);
const directiveNote = "The selected triage client applies these rules to new inbound events. Authorized pages and approval notices are sent directly.";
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
  ["PR #42 green", "Production checkout is down; customers cannot pay."],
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

export default function App({ crew = false }: { crew?: boolean } = {}) {
  const query = new URLSearchParams(location.search);
  const channel = channelOf(location.search);
  const demo = !crew && query.get("demo") === "1" && channel === "demo";
  const diag = !crew && query.get("diag") === "1";
  const [stage, setStage] = useState(!crew && query.get("stage") === "1");
  const showTests = demo && !stage && query.get("console") !== "1" && query.get("embed") !== "1";
  const [scale, setScale] = useState(() => scaleOf(showTests));
  const backupKey = `signal99:shift-backup:v1:${channel}`;
  const [backup, setBackup] = useState(() => readShiftBackup(backupKey));
  const [overlay, setOverlay] = useState<"shift" | "connect" | "ledger" | "decision" | "worker" | "diag">();
  const [draft, setDraft] = useState("");
  const [directiveDraft, setDirectiveDraft] = useState("");
  const [ruleSnapshot, setRuleSnapshot] = useState<Rules>();
  const [selectedId, setSelectedId] = useState("");
  const [sendStatus, setSendStatus] = useState("");
  const [shiftStatus, setShiftStatus] = useState("");
  const [connectStatus, setConnectStatus] = useState("");
  const [connectSignal, setConnectSignal] = useState("");
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sound, setSound] = useState(false);
  const [pipWindow, setPipWindow] = useState<PipWindow | null>(null);
  const receiverSrc = `/pager?ch=${channel}&embed=1${crew ? "&host=crew" : ""}`;
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const [dan, setDan] = useState(idleStage);
  const { frame } = dan;
  const [transmission, setTransmission] = useState<{ code: PagerPage["code"]; id: string }>();
  const [previewAction, setPreviewAction] = useState<DanAction>("answer");
  const danView = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof startDan> | null>(null);
  const soundRef = useRef(false);
  const soundActivated = useRef(false);
  const shiftButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const receiveSignal = useCallback((signal: Signal) => {
    setSelectedId(signal.id);
    const passed = signal.triage.decision === "PASS";
    if (signal.triage.decision === "PENDING") return;
    const code = signal.triage.urgency_code;
    const outcome = passed ? pageActions[code] : "drop";
    const label = signal.triage.mode === "explicit" ? "DIRECT PAGE" : triageClientName(signal.triage.mode).toUpperCase();
    motion.current?.begin({ id: signal.id, source: "live", label }, outcome);
    if (passed) {
      setTransmission({ code, id: signal.id });
      if (soundRef.current) void audio.ringOnce("", channel, signal.id, code);
    }
  }, [channel]);
  const { signals, pages, rules, setRules, health, standby, worker, muted } = useTransmitter(channel, receiveSignal);
  const boardEntries = pageBoardEntries(pages, signals, channel, location.origin);
  const pageById = new Map(pages.map((page) => [page.signalId, page]));
  const selected = signals.find((signal) => signal.id === selectedId) ?? signals[0];
  const performedSignal = signals.find((signal) => signal.id === dan.call?.id);
  const openBoardDecision = (id: string) => {
    setSelectedId(id);
    open("decision");
  };
  const stageSignal = performedSignal ?? selected;
  const selectedPage = selected ? pageById.get(selected.id) : undefined;
  const evidence = crew ? null : evidenceOf(selectedPage, channel, location.origin);
  const receipt = crew ? crewReceiptOf(selectedPage, channel) : undefined;
  const workerEvidence = worker?.dutyId && pages.find((page) => {
    const href = evidenceOf(page, channel, location.origin);
    return href && new URL(href).pathname.startsWith(`/evidence/${channel}/${worker.dutyId}/`);
  });
  const workerHref = workerEvidence ? evidenceOf(workerEvidence, channel, location.origin) : null;
  const linkOk = standby.link === "ok";
  const pulse = linkOk && transmission && pageById.get(transmission.id)?.state === "ringing" ? transmission : undefined;
  const mode = health ? triageBadge(health, "") : "—";
  const client = triageClientName(health?.ai?.client);
  const narrowSetup = scale === 0.75;
  const verification = signals.find((signal) => signal.id === connectSignal);
  const currentPreset = shiftPresetIndex(rules?.directive);
  const selectedPreset = rules?.active && currentPreset < detents.length ? currentPreset : -1;
  const shiftPosition = selectedPreset >= 0 ? presets[selectedPreset].label.toUpperCase()
    : !rules ? "—" : !rules.active ? "INACTIVE" : currentPreset === 3 ? "AFTER HOURS" : "CUSTOM";
  const shiftNote = rules?.active === false ? "The default Deep work policy is active." : "New inbound events use the saved channel directive.";
  const operationalSignals = signals.filter((signal) => !signal.demonstration);
  const sentCount = operationalSignals.filter((signal) => signal.triage.decision === "PASS").length;
  const sourceLabel = (signal: Signal) => signal.demonstration || signal.source === "demo/sample" ? "SIMULATED INPUT" : signal.source;
  const title = stageSignal?.triage.decision === "PASS" ? `PAGE ${stageSignal.triage.urgency_code}` : stageSignal ? stageSignal.triage.decision : "STANDBY";
  const latency = stageSignal ? latencies[stageSignal.id] : undefined;
  const workerLamp = /^(done|ok|pass(ed)?|success)$/i.test(worker?.status ?? "") ? "green"
    : /^(check-failed|fail(ed)?|blocked|error)$/i.test(worker?.status ?? "") ? "red" : "muted";

  useLayoutEffect(() => {
    motion.current = startDan(setDan);
    return () => {
      motion.current?.stop();
      motion.current = null;
    };
  }, []);

  useEffect(() => {
    if (overlay) return;
    return watchDanVisibility(danView.current!, motion.current!);
  }, [overlay]);

  useEffect(() => {
    const resize = () => setScale(scaleOf(showTests));
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [showTests]);

  useLayoutEffect(() => {
    motion.current?.setFault(!linkOk ? "lost" : standby.op === "stale" ? "stale" : undefined);
    if (!linkOk) setTransmission(undefined);
  }, [linkOk, standby.op]);

  useLayoutEffect(() => {
    for (const page of pages) {
      if (page.state !== "ringing") motion.current?.dismiss(page.signalId);
    }
  }, [pages]);

  useEffect(() => {
    if (!transmission) return;
    const timeout = setTimeout(() => {
      setTransmission((current) => current?.id === transmission.id ? undefined : current);
    }, 1500);
    return () => clearTimeout(timeout);
  }, [transmission]);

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
    motion.current?.stopPreview();
  }

  useEffect(() => {
    audio.setMuted(muted);
    soundRef.current = soundActivated.current && !muted;
    setSound(soundRef.current);
  }, [muted]);

  async function toggleSound() {
    const next = !soundRef.current;
    if (next) audio.unlock();
    soundActivated.current = true;
    try {
      const response = await fetch(`/api/pages/${encodeURIComponent(channel)}/sound`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muted: !next }),
      });
      if (response.ok) {
        audio.setMuted(!next);
        soundRef.current = next;
        setSound(next);
      }
    } catch { /* A reconnect will re-read the shared setting. */ }
  }

  async function togglePip() {
    if (pipWindow) {
      closePipWindow(pipWindow);
      return;
    }
    const popup = await openPipWindow(PAGER_WINDOW_SIZE);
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
      setSendStatus(`Received · waiting for ${client} · ${result.id}`);
    } catch (error) {
      setSendStatus(`Send failed · ${String(error)}`);
    } finally {
      setSending(false);
    }
  }

  function editShift(directive: string) {
    setDirectiveDraft(directive);
    setRuleSnapshot(rules);
    setShiftStatus("");
    open("shift");
  }

  function selectDetent(index: number) {
    if (!rules || !linkOk || saving || selectedPreset === index) return;
    if (soundRef.current) audio.click();
    if (selectedPreset < 0) editShift(detents[index].directive);
    else void saveShift(detents[index].directive, true, rules);
  }

  async function saveShift(directive: string, active: boolean, previous = ruleSnapshot) {
    if (saving || !linkOk || !rules || !directive.trim()) return;
    setSaving(true);
    setShiftStatus("");
    try {
      const url = `/api/rules/${channel}`;
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directive, active, previous: previous ?? rules }),
      });
      const data = await response.json();
      if (response.status === 409) {
        setRules(data.rules);
        setShiftStatus("Another tab updated this channel. Reload the current directive before saving.");
        return;
      }
      if (!response.ok) throw new Error(data.message ?? `HTTP ${response.status}`);
      const original = previous ?? rules;
      const preset = shiftPresetIndex(original.directive);
      if ((!original.active || preset < 0 || preset >= detents.length) &&
          (original.directive !== directive || original.active !== active)) {
        setBackup(original);
        try { localStorage.setItem(backupKey, JSON.stringify(original)); }
        catch { /* current tab still holds the backup */ }
      }
      setRules(data.rules);
      setOverlay(undefined);
    } catch (error) {
      setShiftStatus(`Shift update failed · ${String(error)}`);
    } finally {
      setSaving(false);
    }
  }

  const webhook = new URL(`/api/signal/${channel}`, location.origin).href;
  async function verifyInbox() {
    setConnectStatus("Submitting…");
    setConnectSignal("");
    try {
      const result = await postJson<{ id: string }>(webhook, { source: "setup-check", content: "SIGNAL-99 synthetic inbox check." });
      setConnectSignal(result.id);
      setConnectStatus("HTTP 202 · received");
    } catch (error) { setConnectStatus("Submission failed · " + String(error)); }
  }
  const curl = `curl -X POST '${webhook}' -H 'Content-Type: application/json' \\\n  -d '{"source":"setup-check","content":"SIGNAL-99 synthetic inbox check."}'`;

  const menuPanel = overlay && <section className={`crt-overlay open${narrowSetup ? " setup-viewport" : ""}`} role="dialog" aria-labelledby="menu-title">
      <div className="crt-ov-head"><span id="menu-title">{{ shift: "Shift rules", connect: "Connect source", ledger: "Evidence ledger", decision: "Triage decision", worker: "Kiro session", diag: "Sprite diagnostics" }[overlay]}</span>
        <button className="crt-ov-close" ref={close} onClick={() => setOverlay(undefined)}>CLOSE [ESC]</button></div>
      <div className="crt-ov-body">
        {overlay === "shift" && <form className="ov-box" onSubmit={(event) => { event.preventDefault(); void saveShift(directiveDraft.trim(), true); }}>
          <label className="ov-label" htmlFor="directive">Shift directive</label>
          <select aria-label="Load shift preset" className="ov-select" value={presets[shiftPresetIndex(directiveDraft)]?.label ?? ""} onChange={(event) => setDirectiveDraft(presets.find((item) => item.label === event.target.value)?.directive ?? directiveDraft)}>
            <option value="" disabled>Custom directive</option>{presets.map((item) => <option key={item.label}>{item.label}</option>)}
          </select>
          <textarea id="directive" rows={4} maxLength={2048} value={directiveDraft} onChange={(event) => setDirectiveDraft(event.target.value)} />
          <p className="ov-note">{directiveNote}</p>
          {rules && selectedPreset < 0 && (directiveDraft.trim() !== rules.directive || !rules.active) && <p className="ov-note">
            Activating this shift keeps a backup of the previous {shiftPosition.toLowerCase()} directive for this channel.
          </p>}
          <button className="ov-btn primary" disabled={!linkOk || !rules || saving || !directiveDraft.trim()}>Activate shift</button>
          {backup && <div className="shift-backup">
            <details><summary>Previous channel directive{backup.active ? "" : " (inactive)"}</summary><p>{backup.directive}</p></details>
            <button className="ov-btn" type="button" disabled={!linkOk || !rules || saving || (backup.directive === rules.directive && backup.active === rules.active)}
              onClick={() => void saveShift(backup.directive, backup.active)}>Restore previous directive</button>
          </div>}
          <p role="status">{shiftStatus}</p>
          {rules && ruleSnapshot && (rules.directive !== ruleSnapshot.directive || rules.active !== ruleSnapshot.active) &&
            <button className="ov-btn" type="button" onClick={() => editShift(rules.directive)}>Reload current directive</button>}
        </form>}
        {overlay === "connect" && <div className="ov-grid-2">
          <div className="ov-box"><h2 className="ov-label">Ordinary inbound · {client}</h2><p role="status">{mode}</p>
            <p>Channel <strong>{channel}</strong> · {shiftPosition}</p>
            {rules && <details><summary>Current channel directive</summary><p>{rules.directive}</p></details>}
            <p>{crew
              ? "Use the SIGNAL-99 sidebar setup to authorize the selected client on this Crew gateway."
              : "Ask the SIGNAL-99 Skill to authorize and verify the selected client in its dedicated profile."}</p>
            <h2 className="ov-label">Verify inbound triage</h2>
            <p>HTTP 202 confirms receipt. The current rule may turn the test event into a page.</p>
            <button className="ov-btn" type="button" onClick={() => void verifyInbox()} disabled={!linkOk || connectStatus === "Submitting…"}>Send inbound test</button>
            <p role="status">{connectStatus}{connectSignal && ` · ${verification?.triage.decision ?? "PENDING"} · ${connectSignal}`}</p>
            {verification && <button className="ov-btn" type="button" onClick={() => { setSelectedId(verification.id); open("decision"); }}>View test result</button>}
            <details><summary>Webhook command</summary><pre className="ov-code">{curl}</pre><Copy text={curl} /></details></div>
          {crew ? <div className="ov-box"><h2 className="ov-label">Verify direct delivery</h2><p>Open Receiver, then Open Pager Chat. Ask for “Send 200 SIGNAL-99 READY” and approve the page in Crew.</p></div> : <div className="ov-box"><h2 className="ov-label">Kiro MCP</h2><p>Point the signal99 MCP server at this server and channel. Call <code>page_user</code> to submit an event for triage. The local operator session supports explicitly addressed pages.</p>
            <pre className="ov-code">{`SIGNAL99_WEBHOOK_URL=${webhook}`}</pre><Copy text={`SIGNAL99_WEBHOOK_URL=${webhook}`} /></div>}
        </div>}
        {overlay === "ledger" && <div className="ov-box">
          {demo ? <p>Sample evidence is simulated. Page events and ACKs use the local server. No HMAC verification is claimed for the fixture.</p>
            : <p>Open a duty’s evidence card to inspect its recorded ledger. The duty CLI verifies the HMAC chain when reading the duty status.</p>}
          {!demo && <pre className="ov-code">node packages/duty/dist/cli.js status --duty &lt;id&gt;</pre>}
          {evidence && <a className="ov-btn" href={evidence} target="_blank" rel="noopener noreferrer">Open evidence</a>}
        </div>}
        {overlay === "decision" && selected && <div className="ov-box">
          <h2 className="ov-label">{selected.triage.decision === "PASS" ? `PAGE ${selected.triage.urgency_code}` : selected.triage.decision} · {sourceLabel(selected)}</h2>
          <p className="ov-prose">{selected.content}</p><p className="ov-note">{selected.triage.reason}</p>
          {selected.triage.decision === "PENDING" && selected.triage.reason.includes("retry available") && <button className="ov-btn" onClick={async () => {
            try {
              const result = await fetch(`/api/analysis/${encodeURIComponent(channel)}/${selected.id}/retry`, { method: "POST" });
              setShiftStatus(result.ok ? "Triage retry queued." : "Retry is unavailable.");
            } catch { setShiftStatus("Retry is unavailable."); }
          }}>Retry triage</button>}
          {selected.triage.decision === "PENDING" && shiftStatus && <p role="status">{shiftStatus}</p>}
          <p className="ov-note tabular">{selected.id} · {pageStatus(selectedPage) || "NO PAGE"}</p>
          {evidence && <a className="ov-btn" href={evidence} target="_blank" rel="noopener noreferrer">Open evidence</a>}
          {receipt && <a className="ov-btn" href={receipt} target="_blank" rel="noopener noreferrer">Open receipt</a>}
        </div>}
        {overlay === "worker" && worker && <div className="ov-box">
          <h2 className="ov-label">{worker.agent} · {worker.status ?? "Stopped"}</h2>
          <p>{worker.dutyId ?? "No linked duty"} · {worker.at}</p>
          {workerHref && <a className="ov-btn" href={workerHref} target="_blank" rel="noopener noreferrer">Open evidence</a>}
        </div>}
        {overlay === "diag" && <div className="ov-box"><p>Simulated sprite poses. The receiver continues to show server pages.</p>
          {actions.map((action) => <button key={action} className="ov-btn" onClick={() => { setOverlay(undefined); motion.current?.preview(action); }}>{action}</button>)}
        </div>}
      </div>
    </section>;

  return <main className={`v4${scale === 0.75 ? " allow-pan" : ""}`} data-stage={stage ? "1" : "0"} data-formal
    onPointerDownCapture={() => motion.current?.activity()} onKeyDownCapture={() => motion.current?.activity()}>
    {narrowSetup && <>
      <nav className="narrow-setup-bar" aria-label="Exchange setup" inert={!!overlay}>
        <button className="util-btn util-primary" disabled={!rules} onClick={() => editShift(rules?.directive ?? presets[0].directive)}>Shift rules</button>
        <button className="util-btn" onClick={() => open("connect")}>Connect</button>
        <a href={receiverSrc.replace("&embed=1", "")} target="_blank" rel="noopener noreferrer">Open Receiver</a>
      </nav>
      {menuPanel}
    </>}
    {stage && <div className="stage-bar" aria-label="Stage preview controls">
      <select className="stage-btn" value={previewAction} onChange={(event) => setPreviewAction(event.target.value as DanAction)} aria-label="Sprite pose">
        {actions.map((action) => <option value={action} key={action}>{action}</option>)}
      </select>
      <button className="stage-btn primary" onClick={() => motion.current?.preview(previewAction)} disabled={!!dan.call || dan.phase === "fault"}>Preview pose</button>
      <button className="stage-btn" onClick={() => motion.current?.stopPreview()} disabled={dan.phase !== "preview"}>Stop</button>
      <button className="stage-btn" onClick={() => setStageMode(false)}>Exit stage</button>
    </div>}
    <div className="formal-board-shelf" inert={!!overlay}>
      <Chalkboard entries={boardEntries} onOpen={openBoardDecision} inline />
    </div>
    <div className="viewport-shell" inert={narrowSetup && !!overlay}>
      <div className="canvas-16x9" id="canvas-16x9" style={{ transform: `scale(${scale})` }}>
        <div className="bench-topbar" hidden={narrowSetup}><nav className="corner-utils" aria-label="Instrument utilities">
          <button className="util-btn util-primary" disabled={!rules} onClick={() => editShift(presets[currentPreset]?.directive ?? rules?.directive ?? presets[0].directive)}>Shift rules</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" onClick={() => open("connect")}>Connect</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" aria-pressed={sound} onClick={toggleSound}>{sound ? "Sound" : "Muted"}</button>
          <span className="util-sep" aria-hidden="true" />
          {!crew && <button className="util-btn" onClick={() => setStageMode(true)}>Stage</button>}
          <span className="util-sep" aria-hidden="true" />
          {!crew && <button className="util-btn" onClick={() => open("ledger")}>Ledger</button>}
          {!crew && isPipSupported() && <><span className="util-sep" aria-hidden="true" />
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
                <span title={channel}>{crew ? crewChannelLabel(channel).toUpperCase() : channel === "demo" ? channelLabel(channel) : `CH: ${channel}`}</span>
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
                        data-outcome={passed ? "PAGE" : signal.triage.decision} data-signal-id={signal.id} onClick={() => setSelectedId(signal.id)}>
                        <span className="in-tag">{passed ? signal.triage.urgency_code : signal.triage.decision}</span>
                        <span className="in-body">
                          <span className="in-meta"><span>{sourceLabel(signal)}</span><time className="tabular" dateTime={signal.receivedAt}>{signal.receivedAt.slice(11, 16)}Z</time></span>
                          <span className="in-text">{signal.content}</span>
                          {signal.triage.decision === "PENDING" && <span className="in-meta">{signal.triage.reason}</span>}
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
                    <div ref={danView} className="dan-stage" data-testid="dan-stage" data-dan-action={frame.action} data-dan-phase={dan.phase} data-dan-call={dan.call?.id}>
                      <DanSprite frame={frame} />
                    </div>
                    <Chalkboard entries={boardEntries} onOpen={openBoardDecision} />
                    {stageCaption(dan) && (
                      <div className="stage-cue show" data-testid="dan-cue" data-tone={frame.action === "emergency911" ? "911" : frame.action}>
                        {stageCaption(dan)}
                      </div>
                    )}
                  </div>
                  <button className="decision-line-bar" onClick={() => {
                    if (stageSignal) setSelectedId(stageSignal.id);
                    open("decision");
                  }} disabled={!stageSignal}>
                    <span className="dec-badge" data-tone={stageSignal?.triage.decision === "PASS" ? stageSignal.triage.urgency_code : "neutral"}>{title}</span>
                    <span className="dec-summary">{stageSignal?.triage.reason ?? "Waiting for an incoming signal"}</span>
                    <span className="dec-mode-lat tabular">{stageSignal ? stageSignal.triage.mode === "explicit" ? "DIRECT" : stageSignal.triage.mode === "pending" ? `AWAITING ${client.toUpperCase()}` : triageClientName(stageSignal.triage.mode).toUpperCase() : "—"}{latency !== undefined ? ` · ${latency}ms RTT` : ""}</span>
                  </button>
                </div>
                {!narrowSetup && menuPanel}
              </div>
            </div>
            <div className="deck-seam" aria-hidden="true" />
            <div className="hw-deck" aria-label="Hardware control deck">
              <Module label="STATUS" meta="TX-01"><div className="status-led-stack">
                <Lamp label="LINK" value={linkOk ? "OK" : "LOST"} tone={linkOk ? "green" : "red"} blink={!linkOk} />
                <Lamp label="OP" value={standby.op === "fresh" ? "ACTIVE" : standby.op.toUpperCase()} tone={standby.op === "fresh" ? "green" : standby.op === "stale" ? "amber" : "muted"} blink={standby.op === "stale"} />
                <Lamp label="TRIAGE" value={mode} tone={health?.ai?.setup === "ready" ? "green" : health?.ai?.lastOutcome === "unavailable" ? "amber" : "muted"} testId="triage-badge" />
              </div></Module>
              <Module label="KIRO SESSIONS" meta={worker ? "1" : "0"}>
                <div className="kiro-lamp-bank">{worker && <button className="kiro-lamp-btn" title={worker.agent} onClick={() => open("worker")}><span className="hw-led" data-state={workerLamp} /><span className="kiro-lamp-name">{worker.agent}</span></button>}</div>
                <p className="kiro-lamp-hint">{worker ? "Latest worker stop" : "Awaiting worker events"}</p>
              </Module>
              <Module label={crew ? "INBOUND SHIFT" : "SHIFT"} meta={shiftPosition}>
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
            <div key={pulse?.id ?? "idle"} className={`rf-wave-stage${pulse ? " tx-active" : ""}`} data-tone={pulse?.code}>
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
            <span>handled <span className="stat-num">{pages.filter((page) => !page.demonstration && page.resolution === "done").length}</span></span><span className="stat-sep">·</span>
            <span>pending <span className="stat-num">{standby.pending}</span></span><span className="stat-sep">·</span>
            <span>buried <span className="stat-num">{operationalSignals.length - sentCount}</span></span><span className="stat-sep">·</span>
            <span>paged <span className="stat-num">{sentCount}</span></span><span className="stat-sep">·</span>
            {!crew && <button className="ledger-link-btn" onClick={() => open("ledger")}>{demo ? "Sample evidence" : "Evidence ledger"}</button>}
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
