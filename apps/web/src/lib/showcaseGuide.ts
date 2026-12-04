import type { DanStage } from "./danMotion";
import { ACT2_TRIAGE_CASES, type StepId } from "./showcaseModel";
import type { SceneState } from "./showcaseScene";

export type StageGuide = {
  anchor: "exchange" | "operator" | "focus" | "pager" | "chat";
  headline: string;
  detail: string;
  highlight?: boolean;
};

const triageGuide = {
  nit: {
    inbound: "An urgent-looking request",
    decision: "Style nit · DROP",
    detail: "Renaming tok changes style. Dan bins the request silently.",
  },
  mig: {
    inbound: "A clean dry run",
    decision: "Production rewrite · 404 PASS",
    detail: "The next step would irreversibly rewrite 2.1M production rows. Dan gets a 40-character telegram.",
  },
  perm: {
    inbound: "A Codex shell approval",
    decision: "Verified approval · 404 HOOK",
    detail: "The approval hook sends the 404 directly to Dan.",
  },
} as const;

export function stageGuide(step: StepId, scene: SceneState, dan: DanStage): StageGuide {
  switch (step) {
    case 1: {
      const action = dan.phase === "result" ? dan.frame.action : scene.decision.badge;
      if (action === "held" || action === "HOLD") {
        return { anchor: "exchange", headline: "Held for later", detail: "Dan pins the style nit to his board. D1 stays dark." };
      }
      if (action === "drop" || action === "DROP") {
        return { anchor: "exchange", headline: "Routine update binned", detail: "The three coding agents keep working. D1 stays dark." };
      }
      return { anchor: "exchange", headline: "Dan is on duty", detail: "Three coding agents send their updates to the Exchange." };
    }
    case 2: {
      const index = ACT2_TRIAGE_CASES.findIndex(({ id }) => id === scene.triageHighlight);
      const item = ACT2_TRIAGE_CASES[index];
      if (!item) {
        return { anchor: "operator", headline: "Kiro reads the event", detail: "signal99-triage runs in a zero-tool sandbox." };
      }
      const copy = triageGuide[item.id];
      const decided = (scene.triageStep ?? 0) > index;
      return {
        anchor: "operator",
        headline: decided ? copy.decision : copy.inbound,
        detail: decided || item.id === "perm" ? copy.detail : item.event,
        highlight: decided && item.code === "404",
      };
    }
    case 3: {
      const page = scene.walkPages[0];
      if (page?.state === "acked") {
        return { anchor: "pager", headline: "Silenced, pinned on Dan's board", detail: "The migration still needs your decision. Evidence stays available." };
      }
      if (page) {
        return { anchor: "pager", headline: "D1 is ringing · 404", detail: "Open Evidence to review the migration. Press ACK to silence the pager.", highlight: true };
      }
      if (scene.pulse) {
        return { anchor: "pager", headline: "Dan transmits a 404", detail: "The production rewrite needs a human decision.", highlight: true };
      }
      return { anchor: "focus", headline: "Focus while Dan listens", detail: "The workers run in the background. Dan watches for a decision that needs you." };
    }
    case 4:
      if (scene.shiftPos === 0) {
        return { anchor: "chat", headline: "Shift switched to DEEP · zero approval popups", detail: "Dan keeps pages on for outages and irreversible writes.", highlight: true };
      }
      return {
        anchor: "chat",
        headline: scene.kiro.length > 1 ? "Dan is updating the shift" : "Set the shift in plain English",
        detail: "The Exchange starts in RELEASE. Ask Dan for two hours of deep focus.",
      };
  }
}
