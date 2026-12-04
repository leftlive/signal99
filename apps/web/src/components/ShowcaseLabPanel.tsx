import { useEffect, useLayoutEffect, useRef, useState } from "react";
import PagerD1 from "./PagerD1";
import { Exchange } from "./ShowcaseDesktop";
import * as audio from "../lib/audio";
import { idleStage, startDan, type DanStage } from "../lib/danMotion";
import { PAGE_ACTIONS, SHIFT_STRATEGIES, telegramLine, type UrgencyCode } from "../lib/showcaseModel";
import { initialScene, type LogRow, type SceneState } from "../lib/showcaseScene";

const READ_MS = 1100;
const READ_MS_REDUCED = 200;

export type LabEvent = { key: number; label: string; source: string; content: string };
export type LabOutcome = {
  decision: "PASS" | "DROP";
  code?: UrgencyCode;
  /** Pager text only, without the code. */
  pagerText?: string;
  reason: string;
};

type PagerView = { code: UrgencyCode; text: string; state: "ringing" | "acked" };

let rowSeq = 9000;

function seedScene(shiftIndex: number): SceneState {
  const base = initialScene(1);
  return {
    ...base,
    shiftPos: shiftIndex,
    pins: [],
    terms: base.terms,
    decision: { badge: "STANDBY", tone: "neutral", text: "Waiting for a test event", mode: SHIFT_STRATEGIES[shiftIndex].detent },
  };
}

function clock(): string {
  return new Date().toISOString().slice(11, 16) + "Z";
}

function usePrefersReduced(): boolean {
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/**
 * The Strategy Lab's right side: the walkthrough's TX-01 exchange and D1 pager, driven by one
 * test event. The event enters the incoming log, signal99-triage reads it against the active
 * policy, then it is binned (pager stays dark) or the D1 lights and rings with the telegram.
 */
export default function ShowcaseLabPanel({
  shiftIndex,
  event,
  outcome,
  live,
  shiftLabel,
  agentLabel,
  note,
  receiptHref,
  livePageState,
  onLiveAck,
  onLiveLog,
  onLiveRing,
  onPhase,
}: {
  shiftIndex: number;
  event?: LabEvent;
  /** Present once the decision is known (immediately offline, after the agent answers live). */
  outcome?: LabOutcome;
  live: boolean;
  shiftLabel: string;
  agentLabel: string;
  note?: string;
  receiptHref?: string;
  livePageState?: "ringing" | "acked" | "resolved";
  onLiveAck?: () => void;
  onLiveLog?: () => void;
  onLiveRing?: () => void;
  /** Reports "reading" while signal99-triage is reading the event against the policy. */
  onPhase?: (phase: "idle" | "reading" | "decided") => void;
}) {
  const reduced = usePrefersReduced();
  const [scene, setScene] = useState<SceneState>(() => seedScene(shiftIndex));
  const [dan, setDan] = useState<DanStage>(idleStage);
  const [phase, setPhase] = useState<"idle" | "reading" | "decided">("idle");
  const [shown, setShown] = useState<LabOutcome>();
  const [localPager, setPager] = useState<PagerView>();
  const [size, setSize] = useState({ scale: 1, height: 626 });

  const motion = useRef<ReturnType<typeof startDan> | null>(null);
  const rowId = useRef(0);
  const startedAt = useRef(0);
  const txRef = useRef<HTMLDivElement>(null);
  const chassisRef = useRef<HTMLDivElement>(null);
  const eventKey = event?.key;
  useEffect(() => onPhase?.(phase), [phase, onPhase]);
  const outcomeRef = useRef(outcome);
  outcomeRef.current = outcome;
  const outcomeSig = outcome ? [outcome.decision, outcome.code, outcome.pagerText, outcome.reason].join("|") : "";

  useLayoutEffect(() => {
    motion.current = startDan(setDan);
    return () => {
      motion.current?.stop();
      motion.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const el = txRef.current;
    const chassis = chassisRef.current;
    if (!el || !chassis) return;
    const measure = () => {
      const scale = Math.min(1, el.clientWidth / chassis.offsetWidth);
      const height = chassis.offsetHeight * scale;
      setSize((previous) => previous.scale === scale && previous.height === height ? previous : { scale, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(chassis);
    measure();
    return () => observer.disconnect();
  }, []);

  // The slider is the shift: keep the TX-01 deck in step with it.
  useEffect(() => {
    setScene((s) => ({
      ...s,
      shiftPos: shiftIndex,
      decision: phase === "idle"
        ? { badge: "STANDBY", tone: "neutral", text: "Waiting for a test event", mode: SHIFT_STRATEGIES[shiftIndex].detent }
        : s.decision,
    }));
  }, [shiftIndex, phase]);

  // A new event enters the exchange.
  useEffect(() => {
    motion.current?.reset();
    setShown(undefined);
    setPager(undefined);
    if (eventKey === undefined || !event) {
      setPhase("idle");
      setScene((s) => ({ ...s, pulse: undefined, log: s.log.filter((row) => !row.pending) }));
      return;
    }
    const id = ++rowSeq;
    rowId.current = id;
    startedAt.current = performance.now();
    setPhase("reading");
    const row: LogRow = { id, source: event.source, text: event.content, tag: "...", pending: true, at: clock() };
    setScene((s) => ({
      ...s,
      pulse: undefined,
      log: [row, ...s.log.filter((r) => !r.pending)].slice(0, 9),
      decision: {
        badge: "READING",
        tone: "neutral",
        text: `signal99-triage reads it against the ${SHIFT_STRATEGIES[shiftIndex].detent} policy`,
        mode: live ? "LIVE" : "DEMO",
      },
    }));
    motion.current?.begin({ id: `lab-${eventKey}`, label: event.label, source: "script" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventKey]);

  // The agent's answer arrives: bin it, or light the pager.
  useEffect(() => {
    const outcome = outcomeRef.current;
    if (!event || !outcome || phase !== "reading") return;
    const wait = Math.max(0, (reduced ? READ_MS_REDUCED : READ_MS) - (performance.now() - startedAt.current));
    const timer = setTimeout(() => {
      const id = rowId.current;
      const key = `lab-${event.key}`;
      if (outcome.decision === "DROP") {
        void motion.current?.resolve(key, "drop");
        setScene((s) => ({
          ...s,
          binned: s.binned + 1,
          log: s.log.map((r) => (r.id === id ? { ...r, tag: "DROP", outcome: "DROP", pending: false } : r)),
          decision: { badge: "DROP", tone: "neutral", text: outcome.reason, mode: live ? "LIVE" : "DEMO" },
        }));
      } else {
        const code = outcome.code ?? "001";
        const text = outcome.pagerText ?? "";
        const line = telegramLine(code, text);
        void motion.current?.resolve(key, PAGE_ACTIONS[code]);
        setScene((s) => ({
          ...s,
          pulse: { id, code },
          log: s.log.map((r) => (r.id === id ? { ...r, tag: code, code, outcome: "PAGE", pending: false, text: line } : r)),
          decision: { badge: `${code} PASS`, tone: code, text: line, mode: live ? "LIVE" : "DEMO" },
        }));
        setPager({ code, text, state: "ringing" });
        if (live) onLiveRing?.();
        else audio.beep(code);
      }
      setShown(outcome);
      setPhase("decided");
    }, wait);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventKey, outcomeSig, phase, reduced, live]);

  useEffect(() => {
    if (!scene.pulse) return;
    const timer = setTimeout(() => setScene((s) => ({ ...s, pulse: undefined })), 1400);
    return () => clearTimeout(timer);
  }, [scene.pulse]);

  const pager = !live ? localPager :
    localPager && livePageState && livePageState !== "resolved" ? { ...localPager, state: livePageState } : undefined;
  const lcdMode: "off" | "lit" | "amber" = !pager ? "off" : pager.code === "200" || pager.code === "001" ? "lit" : "amber";
  const ringing = pager?.state === "ringing";
  const decision = phase === "reading" ? "PENDING" : phase === "decided" ? shown?.decision : undefined;
  const telegram = shown?.decision === "PASS" && shown.code ? telegramLine(shown.code, shown.pagerText ?? "") : undefined;

  return (
    <div className="sc-lab-bench" data-testid="lab-panel" data-phase={phase}>
      <div className="sc-lab-tx" ref={txRef} style={{ height: size.height }}>
        <div className="sc-lab-tx-inner" ref={chassisRef} style={{ transform: `scale(${size.scale})` }}>
          <Exchange
            step={1}
            scene={scene}
            dan={dan}
            boardEntries={[]}
            docked
            shiftLabel={shiftLabel}
            testIdPrefix="lab-"
          />
        </div>
      </div>
      <div className="sc-lab-out">
        <div
          className="sc-lab-d1"
          data-testid="lab-pager"
          data-alert-code={pager?.code ?? "none"}
          data-lit={!!pager || undefined}
          data-ringing={ringing || undefined}
        >
          <PagerD1
            mode={lcdMode}
            ringing={ringing}
            link={{ label: live ? "LIVE" : "DEMO", tone: "ok" }}
            operator={{
              label: pager?.code ?? "D1",
              tone: pager?.code === "911" ? "red" : pager?.code === "404" ? "warn" : "ok",
            }}
            lcd={{ "data-code": pager?.code }}
            text={pager?.text ?? "STANDBY"}
            state={!pager ? "NO PENDING PAGES" : pager.state === "acked" ? "ACKED - PENDING" : "RINGING"}
            pending={`PENDING ${pager ? 1 : 0}`}
            actions={{
              ack: ringing ? (live ? onLiveAck : () => { audio.unlock(); audio.click(); setPager((p) => (p ? { ...p, state: "acked" } : p)); }) : undefined,
              log: pager ? (live ? onLiveLog : () => { audio.unlock(); audio.click(); setPager(undefined); }) : undefined,
            }}
          />
        </div>
        <div className="sc-lab-result" data-testid="lab-result" data-decision={decision} role="status" aria-atomic="true">
          <div className="sc-lr-top">
            <p className="sc-lr-event">{event?.label ?? "No event yet"}</p>
          </div>
          <dl className="sc-lr-rows">
            <div className="sc-lr-row">
              <dt>Decision</dt>
              <dd className="sc-lr-decision" data-tone={shown?.decision === "PASS" ? shown.code : undefined}>
                {phase === "reading" ? "Reading policy…" : shown?.decision === "DROP" ? "DROP · binned" : shown ? "PASS · paged" : "Standby"}
              </dd>
            </div>
            <div className="sc-lr-row">
              <dt>Code</dt>
              <dd data-testid="lab-code">{shown?.decision === "PASS" ? shown.code : "—"}</dd>
            </div>
            <div className="sc-lr-row">
              <dt>Telegram</dt>
              <dd>
                {telegram ? (
                  <span className="sc-lr-telegram" data-testid="lab-telegram">{telegram}</span>
                ) : shown?.decision === "DROP" ? (
                  <span className="sc-lr-dim">None · pager stays dark</span>
                ) : (
                  <span className="sc-lr-dim">—</span>
                )}
              </dd>
            </div>
            <div className="sc-lr-row">
              <dt>Reason</dt>
              <dd className="sc-lr-reason">
                {shown?.reason ?? (phase === "reading" ? "signal99-triage is reading the event against the policy…" : "Pick a test event.")}
              </dd>
            </div>
          </dl>
          <p className="sc-lr-source">{agentLabel}</p>
          {note && <p className="sc-lr-note">{note}</p>}
          {receiptHref && <a href={receiptHref}>Open sandbox receipt</a>}
        </div>
      </div>
    </div>
  );
}
