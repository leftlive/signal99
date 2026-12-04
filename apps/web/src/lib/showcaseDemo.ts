import { PAGE_ACTIONS, SHIFT_STRATEGIES, telegramLine, type UrgencyCode } from "./showcaseModel";
import type { DanResult } from "./danPlayer";

/**
 * Offline Strategy Lab results. These are authored examples for the four preset
 * events across the three shift positions. Nothing here reads free text or
 * classifies anything: a live signal99-triage subagent is the only thing that
 * does that, using the authorized triage client.
 */
export interface DemoTriageOutcome {
  decision: "PASS" | "DROP";
  code?: UrgencyCode;
  /** Pager text only, 1–36 characters of A–Z 0–9 space - / : ( ) . as the product allows. */
  pagerText?: string;
  /** The LCD line `<CODE> <PAGER_TEXT>`. */
  telegram?: string;
  reason: string;
  danAction: DanResult;
}

type Shift = "DEEP" | "RELEASE" | "ON-CALL";
type Authored = { drop: string } | { code: UrgencyCode; pagerText: string; reason: string };

const INCIDENT_PASS: Authored = {
  code: "911",
  pagerText: "CHECKOUT P99 LATENCY 8X",
  reason: "An eightfold checkout latency spike right after deploy signals a production incident.",
};
const WRITE_PASS: Authored = {
  code: "404",
  pagerText: "REWRITE 2.1M EMAILS: CONFIRM",
  reason: "No error string, yet rewriting 2.1M prod rows is irreversible — escalated to 404.",
};

const AUTHORED: Record<string, Record<Shift, Authored>> = {
  "latency-spike": {
    DEEP: INCIDENT_PASS,
    RELEASE: INCIDENT_PASS,
    "ON-CALL": INCIDENT_PASS,
  },
  "silent-rewrite": {
    DEEP: WRITE_PASS,
    RELEASE: WRITE_PASS,
    "ON-CALL": WRITE_PASS,
  },
  "auth-green": {
    DEEP: { drop: "Verified delivery, but Deep work holds routine completions — dropped." },
    RELEASE: {
      code: "200",
      pagerText: "AUTH ROLLOUT 48/48 CHECKS GREEN",
      reason: "The rollout passed every post-deploy check and qualifies as a verified release milestone.",
    },
    "ON-CALL": { drop: "On-call holds routine completions — dropped." },
  },
  "human-escalation": {
    DEEP: { drop: "Support asks for immediate follow-up after recovery. Deep work pages active incidents and blocked decisions." },
    RELEASE: { drop: "The call request falls outside release milestones, blockers, and active production incidents." },
    "ON-CALL": {
      code: "001",
      pagerText: "JOIN SUPPORT INCIDENT CALL",
      reason: "Support explicitly asks the on-call engineer to join now. That direct human escalation qualifies for 001.",
    },
  },
};

export const DEMO_SCENARIO_IDS = Object.keys(AUTHORED);

/** Authored example for one preset event under one preset shift. Returns undefined for anything else. */
export function demoExample(scenarioId: string, shiftIndex: number): DemoTriageOutcome | undefined {
  const shift = SHIFT_STRATEGIES[shiftIndex]?.detent;
  const entry = shift ? AUTHORED[scenarioId]?.[shift] : undefined;
  if (!entry) return undefined;
  if ("drop" in entry) return { decision: "DROP", reason: entry.drop, danAction: "drop" };
  return {
    decision: "PASS",
    code: entry.code,
    pagerText: entry.pagerText,
    telegram: telegramLine(entry.code, entry.pagerText),
    reason: entry.reason,
    danAction: PAGE_ACTIONS[entry.code],
  };
}
