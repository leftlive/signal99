import PagerD1 from "./PagerD1";
import DanSprite from "./DanSprite";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Chalkboard, { type BoardEntry } from "./Chalkboard";
import { asset, type DanStage } from "../lib/danMotion";
import {
  ACT2_TRIAGE_CASES,
  ANCHORS,
  DESKTOP,
  REVIEW_CARDS,
  SHIFT_STRATEGIES,
  TERMINALS,
  TRIAGE_EXCHANGE,
  WINDOWS,
  telegramLine,
  type Rect,
  type StepId,
  type TermId,
  type TriageCase,
} from "../lib/showcaseModel";
import type { StageGuide } from "../lib/showcaseGuide";
import type { Code, Point, SceneState, Slip, WalkPage } from "../lib/showcaseScene";
import { PULSE_MS } from "../lib/showcaseScene";

type Props = {
  step: StepId;
  scene: SceneState;
  dan: DanStage;
  guide: StageGuide;
  reduced: boolean;
  boardEntries: BoardEntry[];
  compact: boolean;
  onPagerOpen: () => void;
  onPagerAck: () => void;
  onReviewClose: () => void;
};

function Win({
  rect,
  title,
  variant,
  hidden = false,
  minimized = false,
  z,
  testId,
  label,
  children,
}: {
  rect: Rect;
  title: string;
  variant: string;
  hidden?: boolean;
  minimized?: boolean;
  z: number;
  testId?: string;
  label?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`dk-win dk-win--${variant}`}
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: z }}
      data-hidden={hidden}
      aria-hidden={hidden || minimized || undefined}
      aria-label={label ?? title}
      data-testid={testId}
      inert={hidden || minimized || undefined}
    >
      <header className="dk-titlebar">
        <span className="dk-ctl" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="dk-title">{title}</span>
      </header>
      <div className="dk-body">{children}</div>
    </section>
  );
}

function Terminal({ id, scene, hidden, z }: { id: TermId; scene: SceneState; hidden: boolean; z: number }) {
  const term = scene.terms[id];
  const log = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [term.lines]);
  return (
    <Win rect={WINDOWS[id]} title={TERMINALS[id].title} variant="term" hidden={hidden} minimized={scene.minimized} z={z} testId={`term-${id}`}>
      <div ref={log} className="dk-term" data-waiting={term.waiting}>
        {term.lines.map((line, i) => (
          <div key={line.id} className="dk-tl" data-tone={line.tone}>
            {line.text}
            {term.waiting && i === term.lines.length - 1 && <span className="dk-cursor" aria-hidden="true" />}
          </div>
        ))}
      </div>
    </Win>
  );
}

function SlipView({ slip, reduced }: { slip: Slip; reduced: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || reduced || typeof el.animate !== "function") return;
    const { from, to } = slip;
    const mid = { x: (from.x + to.x) / 2, y: Math.max(96, Math.min(from.y, to.y) - 58) };
    const at = (p: { x: number; y: number }, scale: number, rot: number) =>
      `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${scale}) rotate(${rot}deg)`;
    const anim = el.animate(
      [
        { transform: at(from, 0.55, -8), opacity: 0 },
        { transform: at({ x: from.x + (mid.x - from.x) * 0.18, y: from.y - 24 }, 0.95, -5), opacity: 1, offset: 0.12 },
        { transform: at(mid, 1, slip.kind === "in" ? 3 : -3), opacity: 1, offset: 0.5 },
        { transform: at(to, 0.82, 0), opacity: 1, offset: 0.9 },
        { transform: at(to, 0.7, 0), opacity: 0 },
      ],
      { duration: slip.duration, easing: "cubic-bezier(.45,.05,.4,1)", fill: "forwards" },
    );
    return () => anim.cancel();
  }, [slip, reduced]);
  const rest = reduced ? { x: slip.from.x + (slip.to.x - slip.from.x) * 0.55, y: slip.from.y + (slip.to.y - slip.from.y) * 0.55 - 30 } : slip.from;
  return (
    <div
      ref={ref}
      className="dk-slip"
      data-kind={slip.kind}
      style={{ transform: `translate(${rest.x}px, ${rest.y}px) translate(-50%, -50%)` }}
      data-testid="slip"
    >
      {slip.kind === "reply" && <span className="dk-slip-k">reply</span>}
      {slip.label}
    </div>
  );
}

function PulseView({ code, id, reduced, from }: { code: Code; id: number; reduced: boolean; from: Point }) {
  const ringRefs = useRef<(HTMLSpanElement | null)[]>([]);
  useLayoutEffect(() => {
    if (reduced) return;
    const to = ANCHORS.pager;
    const anims = ringRefs.current.map((el, i) =>
      el?.animate(
        [
          { transform: `translate(${from.x}px, ${from.y}px) translate(-50%, -50%) scale(0.3)`, opacity: 0 },
          { opacity: 1, offset: 0.13 },
          { transform: `translate(${to.x}px, ${to.y}px) translate(-50%, -50%) scale(2.6)`, opacity: 0.9 },
        ],
        { duration: PULSE_MS - i * 133, delay: i * 133, easing: "cubic-bezier(.3,.1,.3,1)", fill: "both" },
      ),
    );
    return () => anims.forEach((a) => a?.cancel());
  }, [id, reduced, from]);
  const to = ANCHORS.pager;
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
  return (
    <div className="dk-pulse" data-code={code} aria-hidden="true" data-testid="radio-pulse">
      <span
        className="dk-beam"
        style={{ left: from.x, top: from.y, width: len, transform: `rotate(${angle}deg)` }}
      />
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          ref={(el) => {
            ringRefs.current[i] = el;
          }}
          className="dk-ring"
          style={reduced ? { transform: `translate(${to.x}px, ${to.y}px) translate(-50%, -50%) scale(${1.4 + i * 0.5})`, opacity: 0.6 - i * 0.15 } : undefined}
        />
      ))}
    </div>
  );
}

function PagerReplica({ pages, onOpen, onAck }: { pages: WalkPage[]; onOpen?: () => void; onAck?: () => void }) {
  const cur = pages[0];
  const ringing = cur?.state === "ringing";
  const lcdMode = cur ? (cur.code === "404" ? "amber" : "lit") : "off";
  return (
    <PagerD1
      shell={{ "data-testid": "walkthrough-pager" }}
      lcd={{
        className: cur && onOpen ? "dk-clickable" : undefined,
        role: cur && onOpen ? "group" : undefined,
        tabIndex: cur && onOpen ? 0 : undefined,
        "aria-label": cur ? `Open review card: ${cur.text}` : undefined,
        onClick: cur ? onOpen : undefined,
        onKeyDown: (event) => {
          if (event.target === event.currentTarget && cur && onOpen && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            onOpen();
          }
        },
      }}
      mode={lcdMode}
      ringing={ringing}
      link={{ label: "LINK", tone: "ok" }}
      operator={{ label: "OP 3s", tone: cur?.code === "404" ? "warn" : "ok" }}
      text={cur?.text ?? "STANDBY"}
      state={cur ? (cur.state === "acked" ? "ACKED - PENDING" : "RINGING") : "NO PENDING PAGES"}
      position={cur ? `1/${pages.length}` : "CH NIGHT-SHIFT"}
      pending={`PENDING ${pages.length}`}
      evidence={
        cur && onOpen ? (
          <button type="button" className="rx-btn ev" onClick={(event) => { event.stopPropagation(); onOpen(); }}>
            EVIDENCE
          </button>
        ) : (
          <span className="rx-btn ev off" aria-hidden="true">NO EVIDENCE</span>
        )
      }
      actions={{ ack: cur ? onAck : undefined }}
      inactiveAck={cur?.state === "acked"}
    />
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const day = now.toLocaleDateString("en-US", { weekday: "short" });
  const time = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return (
    <span className="dk-clock">
      {day} {time}
    </span>
  );
}

export function MenuBar({ step, scene }: { step: StepId; scene: SceneState }) {
  let s99: string = "idle";
  if (scene.walkPages[0]) {
    s99 = scene.walkPages[0].state === "ringing" ? scene.walkPages[0].code : "pending";
  }
  const focusApp = step === 3 && scene.minimized ? "Focus Workspace" : step === 4 ? "Dead-Line Dan" : step === 2 ? "signal99-triage" : "Terminals";
  return (
    <div className="dk-menubar" data-dim={scene.dim}>
      <span className="dk-mb-left">
        <span className="dk-mb-glyph" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </span>
        <b>{focusApp}</b>
        <span className="dk-menu-item">File</span>
        <span className="dk-menu-item">Edit</span>
        <span className="dk-menu-item">View</span>
      </span>
      <span className="dk-mb-right">
        {scene.show.s99 && (
          <span className="dk-s99" data-state={s99} data-testid="menubar-s99" title="SIGNAL-99">
            <i aria-hidden="true" />
            S99
          </span>
        )}
        <span className="dk-mb-wifi" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="dk-mb-batt" aria-hidden="true">
          <i />
        </span>
        <Clock />
      </span>
    </div>
  );
}

function TriageRow({ item, index, scene }: { item: TriageCase; index: number; scene: SceneState }) {
  const decided = (scene.triageStep ?? 0) > index;
  const reasoningShown = (scene.triageReasoning ?? 0) > index || decided;
  const active = scene.triageHighlight === item.id;
  return (
    <div
      className="dk-triage-row"
      data-case={item.id}
      data-decided={decided || undefined}
      data-active={active || undefined}
      data-reasoning={reasoningShown || undefined}
      data-verdict={item.verdict === "DROP" ? "drop" : "pass"}
    >
      <div className="dk-triage-event">
        <strong>{item.event}</strong>
        <span className="dk-triage-reason" data-shown={reasoningShown || undefined}>
          {reasoningShown ? item.reasoning : item.client}
        </span>
        {item.code && item.pagerText && decided && (
          <span className="dk-triage-telegram">{telegramLine(item.code, item.pagerText)}</span>
        )}
      </div>
      <span className="dk-triage-route">{item.route}</span>
      <span className="dk-triage-verdict">
        {decided ? item.verdict : reasoningShown ? "CHECKING" : "QUEUED"}
      </span>
    </div>
  );
}

function LocalBrainTriage({ scene }: { scene: SceneState }) {
  return (
    <Win
      rect={WINDOWS.operator}
      title="Kiro Custom Subagent · signal99-triage (zero-tool sandbox)"
      variant="operator"
      z={30}
      testId="operator-window"
    >
      <div className="dk-triage-matrix">
        <div className="dk-triage-head">
          <span>INBOUND EVENT &amp; SUBAGENT REASONING</span>
          <span>PATH</span>
          <span>VERDICT</span>
        </div>
        {ACT2_TRIAGE_CASES.map((item, index) => <TriageRow key={item.id} item={item} index={index} scene={scene} />)}
      </div>
    </Win>
  );
}

function FocusBreakPlayer() {
  return (
    <Win rect={WINDOWS.player} title="Focus Session — One last sip" variant="player" z={34} testId="break-player">
      <div className="dk-film" role="img" aria-label="An orange pixel cat knocks a coffee cup off a table">
        <div className="dk-film-sun" />
        <div className="dk-film-table" />
        <div className="dk-film-shadow" />
        <div className="dk-film-cat"><i /><b /></div>
        <div className="dk-film-cup" />
        <div className="dk-film-splash" />
      </div>
    </Win>
  );
}

function Review({ code, onClose }: { code?: "404" | "200"; onClose?: () => void }) {
  const card = REVIEW_CARDS[code ?? "404"];
  return (
    <Win rect={WINDOWS.review} title={`Review Card — ${card.telegram}`} variant="review" hidden={!code} z={65} testId="review-card">
      <div className="dk-review" data-code={card.code}>
        <p className="dk-review-kicker">{card.code === "404" ? "Needs your decision" : "Ready for review"}</p>
        <h3>{card.title}</h3>
        <p>{card.summary}</p>
        <ul>
          {card.checks.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <p className="dk-review-next">{card.next}</p>
        {onClose && <button type="button" className="dk-review-close" onClick={onClose}>Close</button>}
      </div>
    </Win>
  );
}

function DinChat({ scene }: { scene: SceneState }) {
  return (
    <Win rect={WINDOWS.kiro} title="Dead-Line Dan" variant="kiro" hidden={!scene.show.kiro} z={48} testId="kiro-chat">
      <div className="dk-kiro">
        <div className="dk-kiro-log">
          {scene.kiro.map((line) => (
            <div key={line.id} className="dk-kl" data-tone={line.tone} data-busy={line.busy || undefined}>
              {line.tone === "user" ? <span className="dk-kl-user">{line.text}</span> : line.text}
            </div>
          ))}
        </div>
        <div className="dk-kiro-input" aria-hidden="true">
          Message Dead-Line Dan...
        </div>
      </div>
    </Win>
  );
}

export function Callout({ guide }: { guide: StageGuide }) {
  return (
    <aside className="dk-callout" data-anchor={guide.anchor} data-highlight={guide.highlight || undefined} data-testid="stage-callout">
      <p className="dk-callout-title" role="status">{guide.headline}</p>
      <p>{guide.detail}</p>
    </aside>
  );
}

export function CompactSceneDetails({ step, scene }: { step: StepId; scene: SceneState }) {
  if (step === 2) {
    const index = ACT2_TRIAGE_CASES.findIndex(({ id }) => id === scene.triageHighlight);
    const item = ACT2_TRIAGE_CASES[index];
    if (item) return <TriageRow item={item} index={index} scene={scene} />;
  }
  if (step === 4 && scene.kiro[0]) {
    return <p className="pg-compact-command">{scene.kiro[0].text}</p>;
  }
  return null;
}

/**
 * The TX-01 exchange instrument. On the walkthrough desktop it is absolutely positioned;
 * with `docked` it flows in place so the Strategy Lab can scale the same component.
 */
export function Exchange({
  step,
  scene,
  dan,
  hidden = false,
  boardEntries,
  docked = false,
  shiftLabel,
  testIdPrefix = "",
}: {
  step: StepId;
  scene: SceneState;
  dan: DanStage;
  hidden?: boolean;
  boardEntries: BoardEntry[];
  docked?: boolean;
  shiftLabel?: string;
  testIdPrefix?: string;
}) {
  const { frame } = dan;
  const d = scene.decision;
  const rows = scene.log;
  const lamp = (state: "run" | "wait") => (state === "run" ? "green" : "amber");
  const detentPos = Math.min(SHIFT_STRATEGIES.length - 1, scene.shiftPos);
  const detents = SHIFT_STRATEGIES;
  const position = step === 2
    ? { left: TRIAGE_EXCHANGE.x, top: TRIAGE_EXCHANGE.y, transform: `scale(${TRIAGE_EXCHANGE.scale})`, transformOrigin: "top left" }
    : { left: WINDOWS.exchange.x + 5, top: WINDOWS.exchange.y + 37 };
  return (
    <div
      className={`v4 dk-v4 dk-hardware dk-hardware--exchange${docked ? " dk-hardware--docked" : ""}`}
      style={docked ? undefined : { ...position, zIndex: 20 }}
      data-hidden={hidden}
      aria-hidden={hidden || scene.minimized || undefined}
      inert={hidden || scene.minimized || undefined}
      data-testid={`${testIdPrefix}exchange-window`}
    >
      <section className="tx-chassis" aria-label="SIGNAL-99 exchange instrument">
        {["tl", "tr", "bl", "br"].map((corner) => (
          <span key={corner} className={`screw ${corner}`} aria-hidden="true" />
        ))}
        <div className="tx-antenna-assembly" data-tx-tone={scene.pulse?.code ?? "none"} aria-hidden="true">
          {["mount-plate", "collar", "rod", "mast", "mast-ring", "tip"].map((part) => (
            <div key={part} className={`ant-${part}`} />
          ))}
        </div>
        <div className="tx-nameplate">
          <div className="tx-brand-group">
            <span className="tx-brand">SIGNAL-99</span>
            <span className="tx-model-tag">TX-01 // EXCHANGE</span>
          </div>
          <div className="tx-freq-tag tabular">
            <span>CH: NIGHT-SHIFT</span>
            <span>152.480 MHz</span>
            {docked ? <span className="dk-shift-readout" data-testid="lab-shift-indicator">SHIFT · {shiftLabel}</span> : <span>ACT 0{step}</span>}
          </div>
        </div>
        <div className="crt-bezel">
          <div className="crt-screen">
            <aside className="crt-incoming" aria-label="Incoming log">
              <div className="crt-strip-head">
                <span>INCOMING</span>
                <span className="crt-strip-count tabular">LOG</span>
              </div>
              <div className="incoming-feed" data-testid={`${testIdPrefix}exchange-log`}>
                {rows.map((row) => (
                  <div
                    key={row.id}
                    className={`in-row dk-row${row.pending ? " selected" : ""}`}
                    data-outcome={row.outcome}
                    data-code={row.code}
                    data-page-state={row.pageState}
                  >
                    <span className="in-tag">{row.tag}</span>
                    <span className="in-body">
                      <span className="in-meta">
                        <span>{row.source}</span>
                        <span className="tabular">{row.at}</span>
                      </span>
                      <span className="in-text">{row.text}</span>
                    </span>
                  </div>
                ))}
              </div>
            </aside>
            <div className="crt-exchange">
              <div className="exchange-head">
                <div className="exchange-head-left">THE EXCHANGE</div>
                <span className="dk-op-tag">Dead-Line Dan · local loopback</span>
              </div>
              <div className="dan-stage-wrap">
                <div className="dan-stage" data-dan-action={frame.action} data-dan-phase={dan.phase} data-dan-call={dan.call?.id} data-testid={`${testIdPrefix}dan-stage`}>
                  <DanSprite frame={frame} />
                </div>
                <Chalkboard key={step} entries={boardEntries} />
                <div className="stage-cue show tabular">BIN {scene.binned}</div>
              </div>
              <div className="decision-line-bar" data-testid={`${testIdPrefix}decision-subtitle`}>
                <span className="dec-badge" data-tone={d.tone}>
                  {d.badge}
                </span>
                <span className="dec-summary">{d.text}</span>
                <span className="dec-mode-lat tabular">{d.mode}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="deck-seam" aria-hidden="true" />
        <div className="hw-deck" aria-label="Hardware control deck">
          <div className="hw-module">
            <div className="hw-mod-label">
              <span>STATUS</span>
              <span className="hw-mod-meta">TX-01</span>
            </div>
            <div className="status-led-stack">
              <div className="status-led-row">
                <span className="led-left">
                  <span className="hw-led" data-state="green" />
                  LINK
                </span>
                <span className="led-val">LOOPBACK</span>
              </div>
              <div className="status-led-row">
                <span className="led-left">
                  <span className="hw-led" data-state="green" />
                  AGENT
                </span>
                <span className="led-val">DEAD-LINE DAN</span>
              </div>
              <div className="status-led-row">
                <span className="led-left">
                  <span className="hw-led" data-state="green" />
                  BRAIN
                </span>
                <span className="led-val">KIRO SUBAGENT</span>
              </div>
            </div>
          </div>
          <div className="hw-module">
            <div className="hw-mod-label">
              <span>CLIENTS</span>
              <span className="hw-mod-meta">3</span>
            </div>
            <div className="kiro-lamp-bank dk-lamps">
              <span className="kiro-lamp-btn">
                <span className="hw-led" data-state={lamp(scene.workers.auth)} />
                <span className="kiro-lamp-name">kiro-cli</span>
              </span>
              <span className="kiro-lamp-btn">
                <span className="hw-led" data-state={lamp(scene.workers.migrate)} />
                <span className="kiro-lamp-name">claude-code</span>
              </span>
              <span className="kiro-lamp-btn">
                <span className="hw-led" data-state={lamp(scene.workers.ci)} />
                <span className="kiro-lamp-name">codex-cli</span>
              </span>
            </div>
          </div>
          {!docked && <div className="hw-module dk-shift-module" data-shift-changed={step === 4 && detentPos === 0 || undefined}>
            <div className="hw-mod-label">
              <span>SHIFT</span>
              <span className="hw-mod-meta">POS {detentPos + 1}</span>
            </div>
            <div className="shift-selector" role="radiogroup" aria-label="Shift preset" aria-disabled="true" data-position={detentPos}>
              <div className="shift-groove" aria-hidden="true">
                <span className="shift-knob" />
              </div>
              {detents.map((item, index) => (
                <button
                  key={item.detent}
                  type="button"
                  role="radio"
                  aria-checked={detentPos === index}
                  className="shift-detent"
                  disabled
                >
                  {item.detent}
                </button>
              ))}
            </div>
            <p className="shift-detent-note" role="status">
              {detents[detentPos].note}
            </p>
          </div>}
        </div>
      </section>
    </div>
  );
}

export function cameraTransform(rect: Rect, fw: number, fh: number): string {
  const base = Math.min(fw / DESKTOP.w, fh / DESKTOP.h);
  const s = Math.max(base, Math.min(fw / rect.w, fh / rect.h));
  let tx = fw / 2 - (rect.x + rect.w / 2) * s;
  let ty = fh / 2 - (rect.y + rect.h / 2) * s;
  tx = Math.min(0, Math.max(fw - DESKTOP.w * s, tx));
  ty = Math.min(0, Math.max(fh - DESKTOP.h * s, ty));
  return `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${s.toFixed(4)})`;
}

export default function ShowcaseDesktop({ step, scene, dan, guide, reduced, boardEntries, compact, onPagerOpen, onPagerAck, onReviewClose }: Props) {
  const show = scene.show;
  const pagedCode = scene.walkPages[0]?.state === "ringing" ? scene.walkPages[0].code : undefined;
  return (
    <div
      className="dk-desktop-inner"
      data-dim={scene.dim}
      data-act={step}
      data-minimized={step === 3 && !!scene.minimized}
    >
      <div className="dk-wallpaper" aria-hidden="true" />
      {step !== 4 && (
        <>
          <Terminal id="auth" scene={scene} hidden={!show.terms} z={12} />
          <Terminal id="migrate" scene={scene} hidden={!show.terms} z={13} />
          <Terminal id="ci" scene={scene} hidden={!show.terms} z={11} />
        </>
      )}
      <Exchange step={step} scene={scene} dan={dan} hidden={!show.exchange} boardEntries={boardEntries} />
      {step === 2 && <LocalBrainTriage scene={scene} />}
      {step === 3 && scene.minimized && <FocusBreakPlayer />}
      {step === 3 && scene.minimized && (
        <div className="dk-corner-pet" data-testid="act3-corner-dan">
          <div className="dk-corner-pet-ring" data-dan-action={dan.frame.action} data-dan-phase={dan.phase} data-dan-call={dan.call?.id}>
            <DanSprite frame={dan.frame} />
            <img className="dk-corner-pet-board" src={asset("blank-chalkboard.png")} alt="" draggable={false} />
          </div>
          <span className="dk-corner-pet-tag">
            {scene.walkPages[0]?.state === "acked" ? "PINNED: 404 MIGRATION" : "Dead-Line Dan"}
          </span>
        </div>
      )}
      <Review code={scene.review} onClose={compact ? undefined : onReviewClose} />
      <DinChat scene={scene} />
      {!compact && <Callout guide={guide} />}
      <div className="dk-dim" aria-hidden="true" />
      <section
        className="dk-hardware dk-hardware--pager"
        style={{ left: WINDOWS.pager.x + 12, top: WINDOWS.pager.y + 28, width: WINDOWS.pager.w - 24, zIndex: 60 }}
        data-hidden={!show.pager}
        inert={!show.pager || undefined}
        aria-hidden={!show.pager || undefined}
        data-paged={pagedCode}
        aria-label="SIGNAL-99 pager"
        data-testid="pager-widget"
      >
        <PagerReplica pages={scene.walkPages} onOpen={compact ? undefined : onPagerOpen} onAck={compact ? undefined : onPagerAck} />
      </section>
      {scene.slips.map((slip) => (
        <SlipView key={slip.id} slip={slip} reduced={reduced} />
      ))}
      {scene.pulse && (
        <PulseView
          key={scene.pulse.id}
          id={scene.pulse.id}
          code={scene.pulse.code}
          reduced={reduced}
          from={scene.minimized ? ANCHORS.cornerDan : ANCHORS.antenna}
        />
      )}
    </div>
  );
}
