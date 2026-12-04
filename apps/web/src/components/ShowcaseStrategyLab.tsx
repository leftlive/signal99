import { useMemo, useRef, useState } from "react";
import { shiftPresetIndex } from "../../../server/src/shift-presets";
import ShowcaseLabPanel, { type LabEvent, type LabOutcome } from "./ShowcaseLabPanel";
import ShowcaseShiftSlider from "./ShowcaseShiftSlider";
import * as audio from "../lib/audio";
import { triageClientName } from "../lib/health";
import { lcdText } from "../lib/pagerModel";
import { demoExample } from "../lib/showcaseDemo";
import { LAB_SCENARIOS, SHIFT_STRATEGIES, type LabScenarioChip } from "../lib/showcaseModel";
import { useTransmitter, type Rules } from "../lib/useTransmitter";

async function postJson<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

type LabConnection = Pick<ReturnType<typeof useTransmitter>,
  "signals" | "pages" | "rules" | "setRules" | "health"> & { standby: { link: string } };

const useLabConnection: (channel: string, onSignal: undefined, enabled: boolean) => LabConnection =
  import.meta.env.MODE === "pages"
    ? () => ({ signals: [], pages: [], rules: undefined, setRules: () => {}, health: null, standby: { link: "lost" } })
    : useTransmitter;

export default function ShowcaseStrategyLab({ channel }: { channel: string }) {
  const [demoShift, setDemoShift] = useState(0);
  const [demoScenario, setDemoScenario] = useState<LabScenarioChip>();
  const [statusNote, setStatusNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<"idle" | "reading" | "decided">("idle");
  const [selectedSignal, setSelectedSignal] = useState<{ id: string; scenario: LabScenarioChip }>();
  const eventKey = useRef(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const [event, setEvent] = useState<LabEvent>();
  // The public site is a static demo. Even a same-origin proxy does not opt
  // it into the local Exchange or allow it to point at a duty channel.
  const localLab = import.meta.env.MODE !== "pages" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) &&
    /^judge-[a-z0-9]{6}$/.test(channel);
  const { signals, pages, rules, setRules, health, standby } = useLabConnection(channel, undefined, localLab);
  const live = localLab && standby.link === "ok" && (health?.ai?.setup === "ready" ||
    (!health?.ai?.setup && (health?.mode === "kiro" || health?.mode === "claude" || health?.mode === "codex") &&
      health?.ai?.configured !== false && health?.ai?.lastOutcome !== "unavailable"));
  const clientLabel = triageClientName(health?.ai?.client);
  const channelPath = encodeURIComponent(channel);
  const liveResult = live && !demoScenario;

  // Slider position: the live rules when connected, else the offline demo shift. Rules
  // that match no detent (for example After hours set elsewhere) leave the knob unset.
  const livePreset = rules?.active ? shiftPresetIndex(rules.directive) : -1;
  const slider = live ? (livePreset >= 0 && livePreset < SHIFT_STRATEGIES.length ? livePreset : -1) : demoShift;
  const panelShift = Math.max(0, slider);
  const policy = live
    ? (rules?.directive || SHIFT_STRATEGIES[panelShift].directive)
    : SHIFT_STRATEGIES[demoShift].directive;

  const signal = live && selectedSignal ? signals.find((item) => item.id === selectedSignal.id) : undefined;
  const page = live && selectedSignal ? pages.find((item) => item.signalId === selectedSignal.id) : undefined;
  const receiptHref = page?.source === "showcase/sandbox"
    ? `/showcase/receipt/${channelPath}/${encodeURIComponent(page.signalId)}`
    : undefined;

  const outcome = useMemo<LabOutcome | undefined>(() => {
    if (demoScenario) return demoExample(demoScenario.id, demoShift);
    if (!live) return undefined;
    const triage = signal?.triage;
    if (triage?.decision === "DROP") return { decision: "DROP", reason: triage.reason };
    if (triage?.decision === "PASS" && page) {
      return { decision: "PASS", code: page.code, pagerText: lcdText(page).slice(4), reason: triage.reason };
    }
    return undefined;
  }, [live, demoScenario, demoShift, signal?.triage?.decision, signal?.triage?.reason, page?.code, page?.text]);

  function enter(scenario: LabScenarioChip) {
    // Stacked layout: bring the panel into view so the event visibly enters the exchange.
    if (matchMedia("(max-width: 760px)").matches) {
      panelRef.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    setEvent({ key: ++eventKey.current, label: scenario.label, source: scenario.source, content: scenario.content });
  }

  async function selectShift(index: number) {
    const preset = SHIFT_STRATEGIES[index];
    if (!live) {
      setDemoShift(index);
      setDemoScenario(undefined);
      setEvent(undefined);
      return;
    }
    if (busy) return;
    setBusy(true);
    setStatusNote("Saving shift…");
    try {
      const { rules: updated } = await postJson<{ rules: Rules }>(`/api/rules/${channelPath}`, {
        directive: preset.directive,
        active: true,
        previous: rules,
      });
      setRules(updated);
      setDemoScenario(undefined);
      setSelectedSignal(undefined);
      setEvent(undefined);
      setStatusNote("Shift saved");
    } catch {
      setStatusNote("Could not save the shift. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function runScenario(scenario: LabScenarioChip) {
    audio.unlock();
    if (!live) {
      setSelectedSignal(undefined);
      setDemoScenario(scenario);
      enter(scenario);
      return;
    }
    if (busy) return;
    setDemoScenario(undefined);
    setBusy(true);
    setStatusNote("Sending event…");
    setSelectedSignal(undefined);
    enter(scenario);
    try {
      const accepted = await postJson<{ id: string }>(`/api/signal/${channelPath}`, {
        source: "showcase/sandbox",
        sender: "judge",
        content: scenario.content,
      });
      setSelectedSignal({ id: accepted.id, scenario });
      setStatusNote("");
    } catch {
      setEvent(undefined);
      setStatusNote("Could not send the event. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function updatePage(action: "ack" | "resolve") {
    if (!live || !page || busy) return;
    setBusy(true);
    try {
      await postJson(`/api/pages/${channelPath}/${encodeURIComponent(page.signalId)}/${action}`,
        action === "ack" ? {} : { resolution: "logged" });
      setStatusNote("");
    } catch {
      setStatusNote("The receiver could not save this action. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const modeLabel = liveResult ? `Live triage · ${clientLabel}` : "Offline demo";
  const agentLabel = !liveResult
    ? "signal99-triage example (authored, not live)"
    : clientLabel !== "Kiro"
      ? `signal99-triage · ${clientLabel} (zero tools)`
      : "signal99-triage · Kiro custom subagent (zero tools)";
  const reading = phase === "reading";
  const position = slider >= 0 ? `POS ${slider + 1}` : "CUSTOM";

  return (
    <section className="sc-section sc-lab" id="strategy-lab" aria-labelledby="lab-title" data-testid="strategy-lab">
      <div className="sc-container">
        <header className="sc-lab-head">
          <h2 id="lab-title" className="sc-h2">Strategy Lab</h2>
          <span className="sc-lab-mode" data-mode={liveResult ? "live" : "demo"} data-testid="lab-mode-badge">{modeLabel}</span>
        </header>
        <div className="sc-lab-grid">
          <div className="sc-lab-controls">
            <div className="sc-lab-shift">
              <div className="hw-mod-label">
                <span id="lab-shift-label">SHIFT</span>
                <span className="hw-mod-meta">{position}</span>
              </div>
              <ShowcaseShiftSlider value={slider} onChange={(index) => void selectShift(index)} busy={busy} describedBy="lab-policy" />
            </div>
            <div className="sc-lab-policy" data-reading={reading || undefined}>
              <p className="sc-lab-policy-label">Active policy · what signal99-triage reads</p>
              <p id="lab-policy" className="sc-lab-policy-text" data-testid="lab-policy">{policy}</p>
            </div>
            <fieldset>
              <legend>Send a test event</legend>
              <div className="sc-scenario-list">
                {LAB_SCENARIOS.map((scenario) => (
                  <button
                    key={scenario.id}
                    type="button"
                    className="sc-btn sc-btn--ghost"
                    aria-pressed={event?.label === scenario.label}
                    aria-disabled={busy}
                    onClick={() => void runScenario(scenario)}
                    data-testid={`scenario-${scenario.id}`}
                  >
                    <span className="sc-scenario-label">{scenario.label}</span>
                    <span className="sc-scenario-src">{scenario.source}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <p className="sc-lab-note">Native Claude Code and Codex approval alerts bypass shift rules.</p>
          </div>
          <div className="sc-lab-panel" ref={panelRef}>
          <ShowcaseLabPanel
            shiftIndex={panelShift}
            event={event}
            outcome={outcome}
            live={liveResult}
            shiftLabel={slider < 0 ? "CUSTOM" : SHIFT_STRATEGIES[panelShift].detent}
            agentLabel={agentLabel}
            note={liveResult ? statusNote || (signal?.triage?.decision === "PENDING" ? signal.triage.reason : undefined) : undefined}
            receiptHref={receiptHref}
            livePageState={page?.state}
            onLiveAck={!busy && page?.state === "ringing" ? () => void updatePage("ack") : undefined}
            onLiveLog={!busy && page && page.state !== "resolved" ? () => void updatePage("resolve") : undefined}
            onLiveRing={page ? () => void audio.ringOnce("", channel, page.signalId, page.code) : undefined}
            onPhase={setPhase}
          />
          </div>
        </div>
      </div>
    </section>
  );
}
