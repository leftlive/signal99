import { PAGER_WINDOW_SIZE } from "./components/PagerD1";
import DanSprite from "./components/DanSprite";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Chalkboard, { pageBoardEntries } from "./components/Chalkboard";
import { triageBadge } from "./components/Header";
import * as audio from "./lib/audio";
import { actions, idleStage, stageCaption, startDan, watchDanVisibility, type DanAction } from "./lib/danMotion";
import { channelLabel, channelOf, crewReceiptOf, crewSessionKeyOf, evidenceOf, type PagerPage } from "./lib/pagerModel";
import { closePipWindow, isPipSupported, openPipWindow, type PipWindow } from "./lib/pip";
import { useTransmitter, type Rules, type Signal } from "./lib/useTransmitter";
import { triageClientName } from "./lib/health";
import { crewCodeNames, crewLabels as words } from "./lib/crewLabels";
import { useCrewWatch } from "./lib/useCrewWatch";
import CrewFirstRun from "./components/CrewFirstRun";
import "./v4.css";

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
// Crew's app area is narrower than a browser tab and the panel has no receiver bay, so it may shrink further.
const crewScaleOf = () => Math.max(0.55, Math.min(innerWidth / 1260, innerHeight / 720));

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
  // Crew shows the same panel with plain-language words. Other hosts keep the instrument labels.
  const t = (instrument: string, plain: string) => (crew ? plain : instrument);
  const demo = !crew && query.get("demo") === "1" && channel === "demo";
  const diag = !crew && query.get("diag") === "1";
  const [stage, setStage] = useState(!crew && query.get("stage") === "1");
  const showTests = demo && !stage && query.get("console") !== "1" && query.get("embed") !== "1";
  const fit = () => (crew ? crewScaleOf() : scaleOf(showTests));
  const [scale, setScale] = useState(fit);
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
  const watchSummary = useCrewWatch(channel, crew);
  // Tell the Crew page around this panel whether the link and the AI filter are healthy.
  useEffect(() => {
    if (!crew || window.parent === window) return;
    try { window.parent.postMessage({ type: "signal99:health", channel, health, connected: linkOk }, "*"); }
    catch { /* A cross-origin parent may refuse the message. */ }
  }, [crew, channel, health, linkOk]);
  const pulse = linkOk && transmission && pageById.get(transmission.id)?.state === "ringing" ? transmission : undefined;
  const crewFilter = ({ ready: "READY", unverified: "READY", checking: "CHECKING", missing: "NOT INSTALLED", login: "SIGN IN NEEDED", failed: "NOT ANSWERING", restricted: "CAN'T BE USED" } as Record<string, string>)[health?.ai?.setup ?? ""];
  const mode = health ? (crew && crewFilter ? `${triageClientName(health.ai?.client).toUpperCase()} ${crewFilter}` : triageBadge(health, "")) : "—";
  const client = triageClientName(health?.ai?.client);
  const narrowSetup = crew ? scale === 0.55 : scale === 0.75;
  const verification = signals.find((signal) => signal.id === connectSignal);
  const currentPreset = shiftPresetIndex(rules?.directive);
  const selectedPreset = rules?.active && currentPreset < detents.length ? currentPreset : -1;
  const shiftPosition = selectedPreset >= 0 ? presets[selectedPreset].label.toUpperCase()
    : !rules ? "—" : !rules.active ? "INACTIVE" : currentPreset === 3 ? "AFTER HOURS" : "CUSTOM";
  const crewShiftNote = !rules ? "Loading your rules…" : rules.active === false ? words.shiftHint[0] : selectedPreset >= 0 ? words.shiftHint[selectedPreset] : currentPreset === 3 ? words.shiftAfterHours : words.shiftCustom;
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
    const resize = () => setScale(fit());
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

  async function pageAction(page: PagerPage, action: "ack" | "resolve") {
    try {
      await fetch(`/api/pages/${encodeURIComponent(channel)}/${encodeURIComponent(page.signalId)}/${action}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "resolve" ? { resolution: "logged" } : {}),
      });
    } catch { /* The live stream reconciles the state. */ }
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
        setShiftStatus(crew ? "Another window changed the rules. Load the latest rule before saving." : "Another tab updated this channel. Reload the current directive before saving.");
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
      setShiftStatus(`${t("Shift update failed", "Could not save the rules")} · ${String(error)}`);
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
      setConnectStatus(crew ? "Received" : "HTTP 202 · received");
    } catch (error) { setConnectStatus("Submission failed · " + String(error)); }
  }
  const curl = `curl -X POST '${webhook}' -H 'Content-Type: application/json' \\\n  -d '{"source":"setup-check","content":"SIGNAL-99 synthetic inbox check."}'`;

  const menuPanel = overlay && <section className={`crt-overlay open${narrowSetup ? " setup-viewport" : ""}`} role="dialog" aria-labelledby="menu-title">
      <div className="crt-ov-head"><span id="menu-title">{(crew ? words.overlayTitles : { shift: "Shift rules", connect: "Connect source", ledger: "Evidence ledger", decision: "Triage decision", worker: "Kiro session", diag: "Sprite diagnostics" })[overlay]}</span>
        <button className="crt-ov-close" ref={close} onClick={() => setOverlay(undefined)}>CLOSE [ESC]</button></div>
      <div className="crt-ov-body">
        {overlay === "shift" && <form className="ov-box" onSubmit={(event) => { event.preventDefault(); void saveShift(directiveDraft.trim(), true); }}>
          <label className="ov-label" htmlFor="directive">{t("Shift directive", words.directiveLabel)}</label>
          <select aria-label={t("Load shift preset", words.presetPicker)} className="ov-select" value={presets[shiftPresetIndex(directiveDraft)]?.label ?? ""} onChange={(event) => setDirectiveDraft(presets.find((item) => item.label === event.target.value)?.directive ?? directiveDraft)}>
            <option value="" disabled>{t("Custom directive", words.customRule)}</option>{presets.map((item) => <option key={item.label}>{item.label}</option>)}
          </select>
          <textarea id="directive" rows={4} maxLength={2048} value={directiveDraft} onChange={(event) => setDirectiveDraft(event.target.value)} />
          <p className="ov-note">{crew ? words.directiveNote : directiveNote}</p>
          {rules && selectedPreset < 0 && (directiveDraft.trim() !== rules.directive || !rules.active) && <p className="ov-note">
            {crew ? "Saving keeps your previous rule so you can go back to it." : `Activating this shift keeps a backup of the previous ${shiftPosition.toLowerCase()} directive for this channel.`}
          </p>}
          <button className="ov-btn primary" disabled={!linkOk || !rules || saving || !directiveDraft.trim()}>{t("Activate shift", words.activate)}</button>
          {backup && <div className="shift-backup">
            <details><summary>{t("Previous channel directive", "Your previous rule")}{backup.active ? "" : " (off)"}</summary><p>{backup.directive}</p></details>
            <button className="ov-btn" type="button" disabled={!linkOk || !rules || saving || (backup.directive === rules.directive && backup.active === rules.active)}
              onClick={() => void saveShift(backup.directive, backup.active)}>{t("Restore previous directive", words.restoreBackup)}</button>
          </div>}
          <p role="status">{shiftStatus}</p>
          {rules && ruleSnapshot && (rules.directive !== ruleSnapshot.directive || rules.active !== ruleSnapshot.active) &&
            <button className="ov-btn" type="button" onClick={() => editShift(rules.directive)}>{t("Reload current directive", words.reloadDirective)}</button>}
        </form>}
        {overlay === "connect" && <div className="ov-grid-2">
          <div className="ov-box"><h2 className="ov-label">{crew ? words.connectTitle(client) : `Ordinary inbound · ${client}`}</h2><p role="status">{mode}</p>
            <p>{crew ? <>Rule in use: <strong>{shiftPosition}</strong></> : <>Channel <strong>{channel}</strong> · {shiftPosition}</>}</p>
            {rules && <details><summary>{t("Current channel directive", "The rule in full")}</summary><p>{rules.directive}</p></details>}
            <p>{crew
              ? words.connectSignIn
              : "Ask the SIGNAL-99 Skill to sign in and verify the selected client."}</p>
            <h2 className="ov-label">{t("Verify inbound triage", "Try it with a sample event")}</h2>
            <p>{crew ? "Your rules decide whether the sample becomes a page or is filtered out." : "HTTP 202 confirms receipt. The current rule may turn the test event into a page."}</p>
            <button className="ov-btn" type="button" onClick={() => void verifyInbox()} disabled={!linkOk || connectStatus === "Submitting…"}>{t("Send inbound test", words.sendTest)}</button>
            <p role="status">{connectStatus}{connectSignal && ` · ${verification?.triage.decision ?? "PENDING"} · ${connectSignal}`}</p>
            {verification && <button className="ov-btn" type="button" onClick={() => { setSelectedId(verification.id); open("decision"); }}>{t("View test result", words.viewTest)}</button>}
            <details><summary>{t("Webhook command", words.curlSummary)}</summary><pre className="ov-code">{curl}</pre><Copy text={curl} /></details></div>
          {crew ? <div className="ov-box"><h2 className="ov-label">Other ways to send events</h2><p>Ask Dan in his chat to hook up Codex, Claude Code or a CI job. Setup &amp; connections above the panel also lists them.</p></div> : <div className="ov-box"><h2 className="ov-label">Kiro MCP</h2><p>Point the signal99 MCP server at this server and channel. Call <code>page_user</code> to submit an event for triage. The local operator session supports explicitly addressed pages.</p>
            <pre className="ov-code">{`SIGNAL99_WEBHOOK_URL=${webhook}`}</pre><Copy text={`SIGNAL99_WEBHOOK_URL=${webhook}`} /></div>}
        </div>}
        {overlay === "ledger" && <div className="ov-box">
          {demo ? <p>Sample evidence is simulated. Page events and ACKs use the local server. No HMAC verification is claimed for the fixture.</p>
            : <p>Open a duty’s evidence card to inspect its recorded ledger. The duty CLI verifies the HMAC chain when reading the duty status.</p>}
          {!demo && <pre className="ov-code">node packages/duty/dist/cli.js status --duty &lt;id&gt;</pre>}
          {evidence && <a className="ov-btn" href={evidence} target="_blank" rel="noopener noreferrer">Open evidence</a>}
        </div>}
        {overlay === "decision" && selected && <div className="ov-box">
          <h2 className="ov-label">{selected.triage.decision === "PASS" ? (crew ? `SENT TO YOU · ${selected.triage.urgency_code}` : `PAGE ${selected.triage.urgency_code}`) : crew ? ({ DROP: "FILTERED OUT", PENDING: "WAITING" } as Record<string, string>)[selected.triage.decision] ?? selected.triage.decision : selected.triage.decision} · {sourceLabel(selected)}</h2>
          <p className="ov-prose">{selected.content}</p><p className="ov-note">{selected.triage.reason}</p>
          {selected.triage.decision === "PENDING" && selected.triage.reason.includes("retry available") && <button className="ov-btn" onClick={async () => {
            try {
              const result = await fetch(`/api/analysis/${encodeURIComponent(channel)}/${selected.id}/retry`, { method: "POST" });
              setShiftStatus(result.ok ? t("Triage retry queued.", "Trying again.") : t("Retry is unavailable.", "Trying again is not possible right now."));
            } catch { setShiftStatus("Retry is unavailable."); }
          }}>{t("Retry triage", words.retry)}</button>}
          {selected.triage.decision === "PENDING" && shiftStatus && <p role="status">{shiftStatus}</p>}
          <p className="ov-note tabular">{crew ? (pageStatus(selectedPage) || "NOT SENT TO YOU") : `${selected.id} · ${pageStatus(selectedPage) || "NO PAGE"}`}</p>
          {evidence && <a className="ov-btn" href={evidence} target="_blank" rel="noopener noreferrer">Open evidence</a>}
          {receipt && <a className="ov-btn" href={receipt} target="_blank" rel="noopener noreferrer">{t("Open receipt", "Open the delivery receipt")}</a>}
          {crew && crewSessionKeyOf(selectedPage) && <button className="ov-btn" type="button"
            onClick={() => window.parent.postMessage({ type: "signal99:open-session", key: crewSessionKeyOf(selectedPage) }, "*")}>{words.openChat}</button>}
          {crew && selectedPage?.state === "ringing" && <button className="ov-btn" type="button" onClick={() => void pageAction(selectedPage, "ack")}>{words.ack}</button>}
          {crew && selectedPage && selectedPage.state !== "resolved" && <button className="ov-btn" type="button" onClick={() => void pageAction(selectedPage, "resolve")}>{words.log}</button>}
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

  return <main className={`v4${narrowSetup ? " allow-pan" : ""}${crew ? " crew-panel" : ""}`} data-stage={stage ? "1" : "0"} data-formal
    onPointerDownCapture={() => motion.current?.activity()} onKeyDownCapture={() => motion.current?.activity()}>
    {narrowSetup && <>
      <nav className="narrow-setup-bar" aria-label={t("Exchange setup", "Panel controls")} inert={!!overlay}>
        <button className="util-btn util-primary" disabled={!rules} onClick={() => editShift(rules?.directive ?? presets[0].directive)}>{t("Shift rules", words.navShift)}</button>
        <button className="util-btn" onClick={() => open("connect")}>{t("Connect", words.navConnect)}</button>
        {!crew && <a href={receiverSrc.replace("&embed=1", "")} target="_blank" rel="noopener noreferrer">Open Receiver</a>}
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
    {crew && watchSummary && !watchSummary.on && <CrewFirstRun channel={channel} linkOk={linkOk} onAudioGesture={() => { if (soundRef.current) audio.unlock(); }} />}
    <div className="formal-board-shelf" inert={!!overlay}>
      <Chalkboard entries={boardEntries} onOpen={openBoardDecision} inline />
    </div>
    <div className="viewport-shell" inert={narrowSetup && !!overlay}>
      <div className="canvas-16x9" id="canvas-16x9" style={{ transform: `scale(${scale})` }}>
        <div className="bench-topbar" hidden={narrowSetup}><nav className="corner-utils" aria-label="Instrument utilities">
          <button className="util-btn util-primary" disabled={!rules} onClick={() => editShift(presets[currentPreset]?.directive ?? rules?.directive ?? presets[0].directive)}>{t("Shift rules", words.navShift)}</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" onClick={() => open("connect")}>{t("Connect", words.navConnect)}</button>
          <span className="util-sep" aria-hidden="true" />
          <button className="util-btn" aria-pressed={sound} onClick={toggleSound}>{crew ? (sound ? words.navSoundOn : words.navSoundOff) : sound ? "Sound" : "Muted"}</button>
          <span className="util-sep" aria-hidden="true" />
          {!crew && <button className="util-btn" onClick={() => setStageMode(true)}>Stage</button>}
          <span className="util-sep" aria-hidden="true" />
          {!crew && <button className="util-btn" onClick={() => open("ledger")}>Ledger</button>}
          {!crew && isPipSupported() && <><span className="util-sep" aria-hidden="true" />
            <button className="util-btn" aria-pressed={!!pipWindow} onClick={() => void togglePip()}>PiP</button></>}
        </nav></div>
        <div className="bench-row">
          <section className="tx-chassis" aria-label={t("SIGNAL-99 Server Transmitter", words.panelName)}>
            {["tl", "tr", "bl", "br"].map((corner) => <span key={corner} className={`screw ${corner}`} aria-hidden="true" />)}
            <div className="tx-antenna-assembly" data-tx-tone={pulse?.code ?? "none"} data-broken={!linkOk} aria-hidden="true">
              {["mount-plate", "collar", "rod", "mast", "mast-ring", "tip"].map((part) => <div key={part} className={`ant-${part}`} />)}
            </div>
            <div className="tx-nameplate">
              <div className="tx-brand-group"><h1 className="tx-brand">SIGNAL-99</h1><span className="tx-model-tag">{t("TX-01 // SERVER TRANSMITTER", words.modelTag)}</span></div>
              <div className="tx-freq-tag tabular">
                {crew ? <>
                  <span>{words.where}</span>
                  <span>{watchSummary?.on ? words.watching(watchSummary.watching, watchSummary.binned).toUpperCase() : words.watchOff.toUpperCase()}</span>
                  <span>{words.mode}</span>
                </> : <>
                  <span title={channel}>{channel === "demo" ? channelLabel(channel) : `CH: ${channel}`}</span>
                  <span>152.480 MHz</span>
                  <span>{demo ? "SAMPLE DEMO" : "LIVE WEBHOOK"}</span>
                </>}
              </div>
            </div>
            <div className="crt-bezel">
              <div className="crt-screen">
                <aside className="crt-incoming" aria-label={t("Incoming signal wire", words.incomingAria)} inert={!!overlay}>
                  <div className="crt-strip-head"><span>{t("INCOMING", words.incoming)}</span><span className="crt-strip-count tabular">{crew ? words.incomingCount(signals.length) : `${signals.length} ${signals.length === 1 ? "signal" : "signals"}`}</span></div>
                  <div className="incoming-feed">
                    {!signals.length && <p className="wire-empty">{crew ? (linkOk ? words.incomingEmpty : words.incomingConnecting) : linkOk ? "Awaiting webhook signals." : "Connecting to the carrier…"}</p>}
                    {signals.map((signal) => {
                      const passed = signal.triage.decision === "PASS";
                      return <button key={signal.id} className={`in-row${selected?.id === signal.id ? " selected" : ""}`}
                        data-outcome={passed ? "PAGE" : signal.triage.decision} data-signal-id={signal.id} onClick={() => setSelectedId(signal.id)}>
                        <span className="in-tag" title={crew && passed ? crewCodeNames[signal.triage.urgency_code] : undefined}>{passed ? signal.triage.urgency_code : crew ? ({ DROP: "SKIP", PENDING: "WAIT" } as Record<string, string>)[signal.triage.decision] ?? signal.triage.decision : signal.triage.decision}</span>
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
                <div className="crt-exchange" aria-label={t("The Exchange", words.stageAria)} inert={!!overlay}>
                  <div className="exchange-head">
                    <div className="exchange-head-left">{t("THE EXCHANGE", words.stageHead)}</div>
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
                    <span className="dec-summary">{stageSignal?.triage.reason ?? (crew ? words.decisionEmpty : "Waiting for an incoming signal")}</span>
                    <span className="dec-mode-lat tabular">{stageSignal ? stageSignal.triage.mode === "explicit" ? "DIRECT" : stageSignal.triage.mode === "pending" ? (crew ? words.decisionAwaiting(client) : `AWAITING ${client.toUpperCase()}`) : triageClientName(stageSignal.triage.mode).toUpperCase() : "—"}{latency !== undefined ? ` · ${latency}ms RTT` : ""}</span>
                  </button>
                </div>
                {!narrowSetup && menuPanel}
              </div>
            </div>
            <div className="deck-seam" aria-hidden="true" />
            <div className="hw-deck" aria-label="Hardware control deck">
              <Module label={t("STATUS", words.statusModule)} meta={t("TX-01", words.statusMeta)}><div className="status-led-stack">
                <Lamp label={t("LINK", words.lampLink)} value={linkOk ? (crew ? "CONNECTED" : "OK") : crew ? "LOST" : "LOST"} tone={linkOk ? "green" : "red"} blink={!linkOk} />
                {!crew && <Lamp label="OP" value={standby.op === "fresh" ? "ACTIVE" : standby.op.toUpperCase()} tone={standby.op === "fresh" ? "green" : standby.op === "stale" ? "amber" : "muted"} blink={standby.op === "stale"} />}
                <Lamp label={t("TRIAGE", words.lampFilter)} value={mode} tone={health?.ai?.setup === "ready" || (crew && health?.ai?.setup === "unverified") ? "green" : health?.ai?.lastOutcome === "unavailable" ? "amber" : "muted"} testId="triage-badge" />
              </div></Module>
              {crew ? <Module label={words.sessionsModule} meta={watchSummary?.on ? String(watchSummary.watching) : "OFF"}>
                <p className="kiro-lamp-hint" data-testid="crew-watch-summary">{watchSummary?.on ? words.watching(watchSummary.watching, watchSummary.binned) : words.watchOff}</p>
                <p className="kiro-lamp-hint">{watchSummary?.on ? "A chat that waits on you is sent to the filter once." : "Allow session access in Setup & connections."}</p>
              </Module> : <Module label="KIRO SESSIONS" meta={worker ? "1" : "0"}>
                <div className="kiro-lamp-bank">{worker && <button className="kiro-lamp-btn" title={worker.agent} onClick={() => open("worker")}><span className="hw-led" data-state={workerLamp} /><span className="kiro-lamp-name">{worker.agent}</span></button>}</div>
                <p className="kiro-lamp-hint">{worker ? "Latest worker stop" : "Awaiting worker events"}</p>
              </Module>}
              <Module label={crew ? words.shiftModule : "SHIFT"} meta={shiftPosition}>
                <div className="shift-selector" role="radiogroup" aria-label={t("Shift preset", words.shiftAria)} aria-describedby="shift-note"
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
                <p id="shift-note" className="shift-detent-note" role="status" title={shiftStatus || shiftNote}>{shiftStatus || (crew ? crewShiftNote : shiftNote)}</p>
              </Module>
            </div>
          </section>
          {!crew && <div className="rf-corridor" aria-hidden="true">
            <div key={pulse?.id ?? "idle"} className={`rf-wave-stage${pulse ? " tx-active" : ""}`} data-tone={pulse?.code}>
              {rfArcs.map((path, index) => <div key={path} className={`rf-arc rf-arc-${index + 1}`}><svg viewBox="0 0 36 36"><path d={path} /></svg></div>)}
            </div>
            <div className="rf-carrier-line" /><div className="rf-carrier-label" data-broken={!linkOk}>RF TX<br />1-WAY</div>
          </div>}
          {!crew && <aside className="rx-slot" aria-label="Receiver slot">
            <div className="rx-slot-head"><span className="rx-slot-title">RECEIVER · /pager</span></div>
            <iframe className="rx-embed" title="SIGNAL-99 receiver" src={receiverSrc} inert={!!overlay} />
          </aside>}
        </div>
        <footer className="stats-footer" aria-label="Shift statistics">
          <div className="stats-line tabular">
            <span>{t("handled", words.footerHandled)} <span className="stat-num">{pages.filter((page) => !page.demonstration && page.resolution === "done").length}</span></span><span className="stat-sep">·</span>
            <span>{t("pending", words.footerPending)} <span className="stat-num">{standby.pending}</span></span><span className="stat-sep">·</span>
            <span>{t("buried", words.footerBuried)} <span className="stat-num">{operationalSignals.length - sentCount}</span></span><span className="stat-sep">·</span>
            <span>{t("paged", words.footerPaged)} <span className="stat-num">{sentCount}</span></span><span className="stat-sep">·</span>
            {!crew && <button className="ledger-link-btn" onClick={() => open("ledger")}>{demo ? "Sample evidence" : "Evidence ledger"}</button>}
          </div>
          <span className="stats-right-tag tabular">{diag ? `1280x720 · ${scale.toFixed(2)}x` : crew ? words.footerRight : "40-CHAR · ONE-WAY"}</span>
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
