import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import DanSprite from "./DanSprite";
import PagerD1 from "./PagerD1";
import * as audio from "../lib/audio";
import { idleStage, startDan, watchDanVisibility, type DanStage } from "../lib/danMotion";
import { fmtAge } from "../lib/liveness";
import {
  browseCursor,
  canAck,
  canLog,
  canSnooze,
  channelOf,
  crewReceiptOf,
  cursorAfter,
  isSnoozed as snoozedNow,
  lcdText,
  newRings,
  pendingPages,
  snoozeMs,
  stateLabel,
  type PagerPage,
} from "../lib/pagerModel";
import { useTransmitter, type Signal } from "../lib/useTransmitter";
import { shiftPresetIndex, shiftPresets } from "../../../server/src/shift-presets";
import "../crew-console.css";

const PAGE_ACTIONS = { "911": "emergency911", "404": "blocked404", "200": "page200", "001": "page200" } as const;

const SHIFT_TIERS = [
  {
    index: 0,
    label: "Deep",
    code: "DEEP",
    summary: "Pages outages (911) and blockers (404). Holds routine updates, heartbeats, and completions.",
  },
  {
    index: 1,
    label: "Release",
    code: "RELEASE",
    summary: "Pages outages (911), release blockers (404), and milestones (200). Holds chatter and heartbeats.",
  },
  {
    index: 2,
    label: "On-call",
    code: "ON-CALL",
    summary: "Pages outages (911), blockers (404), and direct escalations (001). Holds routine updates.",
  },
] as const;

type GuidePhase = "ready" | "running" | "awaiting-ack" | "done" | "hidden";
type Verification = { run: string; ids?: [string, string] };
type VerificationResult = { triage?: Signal["triage"]; page?: PagerPage };

function readVerification(key: string): Verification | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); }
  catch { return null; }
}

function readGuideDone(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeGuideDone(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Embedded storage may be disabled.
  }
}

function formatLocalTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  } catch {
    return iso.slice(11, 16);
  }
}

function danStatusCopy(dan: DanStage, linkOk: boolean): string {
  if (!linkOk) return "Reconnecting to the channel…";
  if (dan.phase === "fault") return "Connection interrupted. Reconnecting automatically.";
  if (dan.call) {
    const action = dan.frame.action;
    if (action === "drop") return "Routine event filtered.";
    if (action === "emergency911") return "911 · Production incident. Check the pager now.";
    if (action === "blocked404") return "404 · A blocker needs your decision.";
    if (action === "page200") return "Milestone delivered. Press ACK to acknowledge it.";
    return "Triaging incoming event…";
  }
  return "On duty · Paging only when needed";
}

function localizeReason(reason: string): string {
  if (reason === "Authorized Crew page.") return "Delivered directly to the pager.";
  if (reason === "Explicit operator page.") return "Sent directly by the operator.";
  if (reason === "Verified approval event.") return "A coding tool needs approval. Sent a 404 page.";
  return reason;
}

function pageBadgeLabel(page: PagerPage | undefined, code: string): string {
  if (!page) return `Delivered · ${code}`;
  if (page.state === "ringing") return `Awaiting ACK · ${code}`;
  if (page.state === "acked") return `Acknowledged · ${code}`;
  return `Archived · ${code}`;
}

export default function CrewConsole() {
  const channel = useMemo(() => channelOf(location.search), []);
  const guideStorageKey = `signal99:crew-guide-done:v3:${channel}`;

  const runKey = guideStorageKey + ":run";
  const [verification, setVerification] = useState(() => readVerification(runKey));
  const [outcomes, setOutcomes] = useState<VerificationResult[]>([]);
  const [guidePhase, setGuidePhase] = useState<GuidePhase>(() =>
    readGuideDone(guideStorageKey) ? "hidden" : verification?.ids ? "awaiting-ack" : "ready");
  function saveVerification(value: Verification) {
    setVerification(value);
    try { localStorage.setItem(runKey, JSON.stringify(value)); } catch {}
  }
  const [tryError, setTryError] = useState("");
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [soundOn, setSoundOn] = useState(true);
  const [snoozed, setSnoozed] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const [savingShift, setSavingShift] = useState(false);
  const [shiftError, setShiftError] = useState("");
  const [dan, setDan] = useState(idleStage);

  const danView = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof startDan> | null>(null);
  const seenRings = useRef(new Set<string>());
  const gestured = useRef(false);
  const soundOnRef = useRef(true);
  const snoozeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const pagesRef = useRef<PagerPage[]>([]);
  const guideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTryOnce = useRef(false);
  const requestTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const onSignal = useCallback((signal: Signal) => {
    if (signal.triage.decision === "PENDING") return;
    const passed = signal.triage.decision === "PASS";
    const code = signal.triage.urgency_code;
    const outcome = passed ? PAGE_ACTIONS[code] : "drop";
    motion.current?.begin({ id: signal.id, source: "live", label: passed ? `PAGE ${code}` : "DROP" }, outcome);
    if (passed) {
      setCursorId(signal.id);
    }
  }, []);

  const { signals, pages, rules, setRules, health, standby, muted } = useTransmitter(channel, onSignal);
  pagesRef.current = pages;
  const linkOk = standby.link === "ok";

  // Notify parent Crew host about live health & connection status.
  useEffect(() => {
    if (window.parent === window) return;
    try {
      window.parent.postMessage({ type: "signal99:health", channel, health, connected: linkOk }, "*");
    } catch {
      // Ignore cross-origin postMessage restrictions.
    }
  }, [channel, health, linkOk]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (event.source !== window.parent || !pendingTryOnce.current ||
          data?.type !== "signal99:try-once-result" || data.run !== verification?.run) return;
      clearTimeout(requestTimeout.current);
      pendingTryOnce.current = false;
      if (Array.isArray(data.ids) && data.ids.length === 2 && verification) {
        saveVerification({ run: verification.run, ids: data.ids });
        setGuidePhase("awaiting-ack");
      } else {
        setTryError(data.error || "Verification request failed. Try again.");
        setGuidePhase("ready");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [verification]);

  useEffect(() => {
    const ids = verification?.ids;
    if (!ids || guidePhase !== "awaiting-ack" || !linkOk) return;
    const controller = new AbortController();
    const update = async () => {
      try {
        const results = await Promise.all(ids.map(async (id): Promise<VerificationResult> => {
          const response = await fetch(`/api/signals/${encodeURIComponent(channel)}/${encodeURIComponent(id)}`, { signal: controller.signal });
          if (!response.ok) throw new Error("Verification records are unavailable.");
          return response.json();
        }));
        if (controller.signal.aborted) return;
        setOutcomes(results);
        setTryError("");
        if (results[0]?.triage?.decision === "DROP" && results[1]?.triage?.decision === "PASS" &&
            results[1].page?.signalId === ids[1] && results[1].page.ackedAt) finishGuide();
      } catch {
        if (!controller.signal.aborted) setTryError("Verification records are unavailable. Reconnecting…");
      }
    };
    void update();
    const timer = setInterval(update, 1500);
    return () => { controller.abort(); clearInterval(timer); };
  }, [verification, channel, guidePhase, linkOk]);

  function finishGuide() {
    writeGuideDone(guideStorageKey);
    setGuidePhase("done");
    if (guideTimer.current) clearTimeout(guideTimer.current);
    guideTimer.current = setTimeout(() => {
      setGuidePhase("hidden");
      guideTimer.current = null;
    }, 1400);
  }

  useEffect(() => () => {
    if (guideTimer.current) clearTimeout(guideTimer.current);
    clearTimeout(requestTimeout.current);
    for (const timer of snoozeTimers.current.values()) clearTimeout(timer);
    snoozeTimers.current.clear();
  }, []);

  // Dan sprite player lifecycle.
  useLayoutEffect(() => {
    motion.current = startDan(setDan);
    return () => {
      motion.current?.stop();
      motion.current = null;
    };
  }, []);

  useEffect(() => {
    if (!danView.current || !motion.current) return;
    return watchDanVisibility(danView.current, motion.current);
  }, []);

  useLayoutEffect(() => {
    motion.current?.setFault(!linkOk ? "lost" : undefined);
  }, [linkOk]);

  useLayoutEffect(() => {
    for (const page of pages) {
      if (page.state !== "ringing") motion.current?.dismiss(page.signalId);
    }
  }, [pages]);

  // Unlock Web Audio on first user gesture and tick clock every second.
  useEffect(() => {
    const mark = () => {
      gestured.current = true;
      if (soundOnRef.current) audio.unlock();
    };
    window.addEventListener("pointerdown", mark);
    window.addEventListener("keydown", mark);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.removeEventListener("pointerdown", mark);
      window.removeEventListener("keydown", mark);
      clearInterval(tick);
    };
  }, []);

  useEffect(() => {
    soundOnRef.current = !muted;
    setSoundOn(!muted);
    audio.setMuted(muted);
  }, [muted]);

  // Ring once per new ringing page.
  useEffect(() => {
    for (const page of newRings(seenRings.current, pages)) {
      if (soundOnRef.current && gestured.current) {
        void audio.ringOnce("", channel, page.signalId, page.code);
      }
    }
    for (const page of pages) {
      if (page.state !== "ringing" && snoozeTimers.current.has(page.signalId)) {
        clearSnooze(page.signalId);
      }
    }
  }, [pages]); // eslint-disable-line react-hooks/exhaustive-deps

  function clearSnooze(id: string) {
    const timer = snoozeTimers.current.get(id);
    if (timer) clearTimeout(timer);
    snoozeTimers.current.delete(id);
    setSnoozed(({ [id]: _drop, ...rest }) => rest);
  }

  async function postPageAction(id: string, action: "ack" | "resolve", resolution?: "logged") {
    try {
      await fetch(`/api/pages/${encodeURIComponent(channel)}/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resolution ? { resolution } : {}),
      });
    } catch {
      // SSE reconnect will reconcile state.
    }
  }

  const pending = pendingPages(pages);
  const idx = cursorAfter(cursorId, pending);
  const cur: PagerPage | undefined = pending[idx];
  const isSnoozed = cur ? snoozedNow(cur, snoozed[cur.signalId], now) : false;
  const ringing = cur?.state === "ringing" && !isSnoozed;
  const lcdMode = cur ? (cur.code === "404" || isSnoozed ? "amber" : "lit") : "off";
  const receipt = crewReceiptOf(cur, channel);

  async function toggleSound() {
    const next = !soundOnRef.current;
    if (next) audio.unlock();
    try {
      const response = await fetch(`/api/pages/${encodeURIComponent(channel)}/sound`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ muted: !next }),
      });
      if (!response.ok) throw new Error("sound");
      soundOnRef.current = next;
      setSoundOn(next);
      audio.setMuted(!next);
    } catch {
      setShiftError("Could not save sound settings. Try again.");
    }
  }

  function onAck() {
    if (!canAck(cur)) return;
    gestured.current = true;
    if (soundOnRef.current) audio.click();
    clearSnooze(cur.signalId);
    void postPageAction(cur.signalId, "ack");
  }

  function onSnooze() {
    if (!canSnooze(cur)) return;
    gestured.current = true;
    if (soundOnRef.current) audio.click();
    const id = cur.signalId;
    const code = cur.code;
    const ms = snoozeMs(channel);
    clearSnooze(id);
    setSnoozed((prev) => ({ ...prev, [id]: Date.now() + ms }));
    snoozeTimers.current.set(
      id,
      setTimeout(() => {
        snoozeTimers.current.delete(id);
        setSnoozed(({ [id]: _drop, ...rest }) => rest);
        const still = pagesRef.current.find((p) => p.signalId === id);
        if (soundOnRef.current && gestured.current && still?.state === "ringing") {
          void audio.ringOnce("", channel, id, code);
        }
      }, ms),
    );
  }

  function onLog() {
    if (!canLog(cur)) return;
    gestured.current = true;
    if (soundOnRef.current) audio.click();
    clearSnooze(cur.signalId);
    void postPageAction(cur.signalId, "resolve", "logged");
  }

  function onBrowse(step: number) {
    if (pending.length < 2) return;
    gestured.current = true;
    if (soundOnRef.current) audio.click();
    const next = browseCursor({ pages, cursorId, initialized: true }, step);
    setCursorId(next.cursorId);
  }

  async function triggerTryOnce() {
    if (guidePhase === "running" || pendingTryOnce.current) return;
    // Synchronously unlock Web Audio inside the click gesture so the incoming 200 page rings aloud.
    gestured.current = true;
    audio.unlock();

    setTryError("");
    setGuidePhase("running");
    requestTimeout.current = setTimeout(() => {
      if (!pendingTryOnce.current) return;
      pendingTryOnce.current = false;
      setTryError("No verification receipt received. Try again.");
      setGuidePhase("ready");
    }, 17_000);
    const run = verification?.ids ? crypto.randomUUID() : verification?.run ?? crypto.randomUUID();
    saveVerification({ run });
    setOutcomes([]);
    pendingTryOnce.current = true;

    if (window.parent !== window) {
      window.parent.postMessage({ type: "signal99:try-once", run }, "*");
      return;
    }

    try {
      const response = await fetch("/api/demo/try-once", {
        signal: AbortSignal.timeout(15_000),
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run }),
      });
      const result = await response.json().catch(() => ({}));
      clearTimeout(requestTimeout.current);
      pendingTryOnce.current = false;
      if (!response.ok) {
        throw new Error(result.message || result.error || `HTTP ${response.status}`);
      }
      saveVerification({ run, ids: result.ids });
      setGuidePhase("awaiting-ack");
    } catch (error) {
      clearTimeout(requestTimeout.current);
      pendingTryOnce.current = false;
      setTryError(error instanceof Error ? error.message : "Could not send the verification events.");
      setGuidePhase("ready");
    }
  }

  async function selectShift(tierIndex: number) {
    const preset = shiftPresets[tierIndex];
    if (!preset || !linkOk || savingShift) return;
    gestured.current = true;
    if (soundOnRef.current) audio.click();
    setSavingShift(true);
    setShiftError("");
    try {
      const response = await fetch(`/api/rules/${encodeURIComponent(channel)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directive: preset.directive, active: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
      setRules(data.rules);
    } catch (error) {
      setShiftError(error instanceof Error ? error.message : "Could not change the shift.");
    } finally {
      setSavingShift(false);
    }
  }

  const pageById = new Map(pages.map((p) => [p.signalId, p]));
  const currentPreset = shiftPresetIndex(rules?.directive);
  const activeTier = rules?.active && currentPreset >= 0 && currentPreset < 3 ? currentPreset : -1;
  const droppedCount = signals.filter((s) => !s.demonstration && s.triage.decision === "DROP").length;
  const pagedCount = signals.filter((s) => !s.demonstration && s.triage.decision === "PASS").length;
  const opLabel = standby.op === "fresh" ? `OP ${fmtAge(standby.opAgeSec)}` : "DAN ON DUTY";

  const evidenceControl = receipt ? (
    <a className="rx-btn ev" href={receipt} target="_blank" rel="noopener noreferrer" data-testid="crew-receipt">
      RECEIPT
    </a>
  ) : (
    <span className="rx-btn ev off" aria-hidden="true">ONE-WAY</span>
  );

  return (
    <main
      className="crew-console"
      aria-label="SIGNAL-99 Exchange"
      onPointerDownCapture={() => motion.current?.activity()}
      onKeyDownCapture={() => motion.current?.activity()}
    >
      {/* First-use verification clears after ACK. */}
      {guidePhase !== "hidden" && (
        <section
          className={`crew-guide-card crew-guide-${guidePhase}`}
          data-testid="crew-first-run-guide"
          aria-live="polite"
        >
          {guidePhase === "done" ? (
            <p className="crew-guide-done-text">✓ Triage and pager verified</p>
          ) : guidePhase === "awaiting-ack" ? (
            <>
              <p className="crew-guide-hint">Triage verification</p>
              {["Routine update", "Blocker needing a decision"].map((label, index) => {
                const triage = outcomes[index]?.triage;
                const id = verification?.ids?.[index];
                return <p key={label}>{label} · {triage?.decision ?? "Waiting for result"}
                  {triage ? ` · ${triage.reason}` : ""}
                  {triage?.decision === "PENDING" && id && <button type="button" onClick={() => {
                    void fetch(`/api/analysis/${encodeURIComponent(channel)}/${encodeURIComponent(id)}/retry`, { method: "POST" })
                      .then((response) => { if (!response.ok) setTryError("This event cannot be retried right now."); })
                      .catch(() => setTryError("Retry request failed."));
                  }}>Retry event</button>}
                </p>;
              })}
              {outcomes[1]?.page?.state === "ringing" && <p>Press ACK on the pager for the blocker.</p>}
              <button type="button" onClick={() => void triggerTryOnce()} disabled={!linkOk}>Verify again</button>
              {tryError && <p role="alert">{tryError}</p>}
            </>
          ) : (
            <>
              <p className="crew-guide-copy">
                Send two sample events through the connected client and current shift rules.
              </p>
              <button
                type="button"
                className="crew-guide-cta"
                data-testid="try-once-btn"
                disabled={!linkOk || guidePhase === "running"}
                onClick={() => void triggerTryOnce()}
              >
                {guidePhase === "running" ? "Verifying triage and delivery…" : "Verify triage and delivery"}
              </button>
              {tryError && <p className="crew-inline-error" role="alert">{tryError}</p>}
            </>
          )}
        </section>
      )}

      {/* Interactive D1 pager with sound. */}
      <section className="crew-pager-card" aria-label="SIGNAL-99 D1 pager">
        <div className="crew-pager-bar">
          <span className="crew-pager-title">D1 Pager</span>
          <button
            type="button"
            className={`crew-sound-btn${soundOn ? " on" : ""}`}
            aria-pressed={soundOn}
            onClick={toggleSound}
          >
            {soundOn ? "Sound on" : "Muted"}
          </button>
        </div>
        <div className="crew-pager-wrap">
          <PagerD1
            shell={{ className: "rx crew-rx", "data-host": "web", "data-channel": channel }}
            lcd={{ "data-testid": "lcd", "data-code": cur?.code }}
            mode={lcdMode}
            ringing={ringing}
            link={linkOk ? { label: "LINK", tone: "ok" } : { label: "LINK LOST", tone: "bad" }}
            operator={{
              label: opLabel,
              tone: cur?.code === "911" && ringing ? "red" : linkOk ? "ok" : "dim",
            }}
            text={cur ? lcdText(cur) : "STANDBY"}
            state={
              cur ? (
                <span data-testid="state">{stateLabel(cur, snoozed[cur.signalId], now)}</span>
              ) : linkOk ? (
                "Standby · No unacknowledged pages"
              ) : (
                "Reconnecting…"
              )
            }
            position={cur ? `${cur.demonstration ? "Test · " : ""}${idx + 1}/${pending.length}` : "SIGNAL-99"}
            pending={`Pending ${pending.filter((p) => !p.demonstration).length}`}
            evidence={evidenceControl}
            actions={{
              prev: pending.length >= 2 ? () => onBrowse(-1) : undefined,
              next: pending.length >= 2 ? () => onBrowse(1) : undefined,
              ack: canAck(cur) ? onAck : undefined,
              snooze: canSnooze(cur) ? onSnooze : undefined,
              log: canLog(cur) ? onLog : undefined,
            }}
          />
        </div>
      </section>

      {/* Dan status and shift selector. */}
      <section className="crew-duty-card" aria-label="Dead-Line Dan status and shift">
        <div className="crew-dan-row">
          <div
            ref={danView}
            className="crew-dan-stage"
            data-testid="dan-stage"
            data-dan-action={dan.frame.action}
            data-dan-phase={dan.phase}
          >
            <DanSprite frame={dan.frame} />
          </div>
          <div className="crew-dan-info">
            <div className="crew-dan-head">
              <span className="crew-dan-name">Dead-Line Dan</span>
              <span className={`crew-dan-pill${linkOk ? " ok" : ""}`}>{linkOk ? "On duty" : "Offline"}</span>
            </div>
            <p className="crew-dan-status">{danStatusCopy(dan, linkOk)}</p>
            <div className="crew-dan-stats">
              <span className="crew-stat-chip drop">Filtered {droppedCount}</span>
              <span className="crew-stat-chip pass">Paged {pagedCount}</span>
            </div>
          </div>
        </div>

        <div className="crew-shift-block">
          <div className="crew-shift-head">
            <span className="crew-section-label">Shift</span>
            <span className="crew-shift-badge">
              {activeTier >= 0
                ? SHIFT_TIERS[activeTier].label
                : currentPreset === 3
                  ? "After hours"
                  : rules
                    ? "Custom rules"
                    : "Syncing"}
            </span>
          </div>
          <div className="crew-shift-switch" role="radiogroup" aria-label="Shift">
            {SHIFT_TIERS.map((tier) => {
              const selected = activeTier === tier.index;
              return (
                <button
                  key={tier.code}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`crew-shift-btn${selected ? " active" : ""}`}
                  disabled={!linkOk || savingShift}
                  onClick={() => void selectShift(tier.index)}
                >
                  <span className="crew-shift-dot" aria-hidden="true" />
                  <span>{tier.label}</span>
                </button>
              );
            })}
          </div>
          <p className="crew-shift-desc">
            {activeTier >= 0
              ? SHIFT_TIERS[activeTier].summary
              : currentPreset === 3
                ? "Pages only critical production incidents (911). Holds all other events."
                : rules?.directive
                  ? `Custom rules: ${rules.directive}`
                  : "Loading shift rules…"}
          </p>
          {shiftError && <p className="crew-inline-error" role="alert">{shiftError}</p>}
        </div>
      </section>

      {/* Inbound activity with filter and delivery states. */}
      <section className="crew-feed-card" aria-label="Inbound activity">
        <div className="crew-feed-head">
          <span className="crew-section-label">Inbound activity</span>
          <span className="crew-feed-counts">
            Filtered {droppedCount} · Delivered {pagedCount}
          </span>
        </div>
        {signals.length === 0 ? (
          <p className="crew-feed-empty">No inbound events yet. Verify triage or open Dead-Line Dan.</p>
        ) : (
          <ul className="crew-feed-list">
            {signals.slice(0, 15).map((signal) => {
              const decision = signal.triage.decision;
              const page = pageById.get(signal.id);
              const tone = decision === "DROP"
                ? "drop"
                : decision === "PASS"
                  ? `pass-${signal.triage.urgency_code}`
                  : "pending";
              return (
                <li key={signal.id} className={`crew-feed-item ${tone}`} data-decision={decision}>
                  <div className="crew-feed-top">
                    <span className={`crew-feed-tag ${tone}`}>
                      {decision === "DROP"
                        ? "Filtered"
                        : decision === "PASS"
                          ? pageBadgeLabel(page, signal.triage.urgency_code)
                          : "Triaging"}
                    </span>
                    <time className="crew-feed-time" dateTime={signal.receivedAt}>
                      {formatLocalTime(signal.receivedAt)}
                    </time>
                  </div>
                  <p className="crew-feed-content">{signal.demonstration && "[Test]"}{signal.content}</p>
                  {signal.triage.reason && (
                    <p className="crew-feed-reason">{localizeReason(signal.triage.reason)}</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
