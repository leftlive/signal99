import type { DanStage } from "./danMotion";
import type { SceneState } from "./showcaseScene";
import type { StepId } from "./showcaseModel";

export type GuideTone = "lime" | "amber";
export type GuidePointer = "bottom" | "right" | "top" | "left";

export type StageGuide = {
  headline: string;
  badge: string;
  tip: string;
  tone: GuideTone;
  pointer: GuidePointer;
  anchor: "incoming" | "worker" | "break" | "pager" | "setup";
  urgent?: boolean;
};

export function stageGuide(
  step: StepId,
  scene: SceneState,
  dan: DanStage,
): StageGuide | undefined {
  if (step === 1) {
    const tip =
      dan.phase === "result" && dan.frame.action === "held"
        ? "Non-blocking nits are pinned to Dan's chalkboard for later — zero buzz."
        : dan.phase === "result" && dan.frame.action === "drop"
          ? "Multi-client chatter stops at the Exchange — your D1 pager stays dark."
          : "Kiro CLI, Claude Code, and Codex CLI stream into Dan first — routine noise hits the bin.";
    return {
      headline: "Absorb the multi-client flood.",
      badge: "ACT 01 · NOISE SHIELD",
      tip,
      tone: "lime",
      pointer: "bottom",
      anchor: "incoming",
    };
  }
  if (step === 2) {
    const active = scene.triageStep ?? 0;
    const tip =
      active >= 3
        ? "2.1M-row DB migration exceeds DEEP rules — Dan holds the 404 gate for your call."
        : active === 2
          ? "Codex shell permission hits the 404 approval hook directly — never buried in a tab."
          : active === 1
            ? "CI heartbeat green matches routine noise — dropped silently, pager stays dark."
            : "One shift policy classifies every inbound event through your authorized local client.";
    return {
      headline: "One shift rule. Clear pass vs drop.",
      badge: "ACT 02 · LOCAL BRAIN TRIAGE",
      tip,
      tone: active >= 2 ? "amber" : "lime",
      pointer: "right",
      anchor: "worker",
    };
  }
  if (step === 3) {
    if (scene.reviewed) return;
    if (scene.walkPages[0]) {
      const acked = scene.walkPages[0].state === "acked";
      return {
        headline: acked ? "Silenced, never forgotten." : "Walk away cleanly. Return for one buzz.",
        badge: acked ? "ACKED · PINNED" : "ACT 03 · 404 BUZZ",
        tip: acked
          ? "ACK silenced the buzz while pinning 404 MIGRATION to Dan's chalkboard."
          : "Click the D1 pager for the Review Card, or press ACK to silence and pin.",
        tone: acked ? "lime" : "amber",
        pointer: "top",
        anchor: "pager",
        urgent: !acked,
      };
    }
    if (scene.pulse) {
      return {
        headline: "Walk away cleanly. Return for one buzz.",
        badge: "ACT 03 · 404 PULSE",
        tip: "Dan wakes up and fires the 404 radio pulse straight to your corner D1 pager.",
        tone: "amber",
        pointer: "top",
        anchor: "pager",
        urgent: true,
      };
    }
    return {
      headline: "Walk away cleanly. Return for one buzz.",
      badge: "ACT 03 · FOCUS MODE",
      tip: "Terminals stay minimized while workers keep running — only a real gate rings.",
      tone: "amber",
      pointer: "bottom",
      anchor: "break",
    };
  }
  if (step === 4) {
    const tip =
      scene.decision.badge === "DEEP ACTIVE" || scene.show.terms
        ? "Dead-Line Dan switched the channel to DEEP with zero modal approvals and returned a 3-line brief."
        : scene.show.exchange
          ? "Updating your local channel rules directly — no JSON editing or permission popups."
          : "Ask Dead-Line Dan in plain English to tighten the shift or summarize what was dropped.";
    return {
      headline: "Tell Dead-Line Dan in plain English.",
      badge: "ACT 04 · DEAD-LINE DAN",
      tip,
      tone: "lime",
      pointer: "left",
      anchor: "setup",
    };
  }
}
