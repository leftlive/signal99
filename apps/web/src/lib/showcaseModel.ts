import { shiftPresets } from "../../../server/src/shift-presets";
import type { DanAction, DanResult } from "./danPlayer";
import type { PagerPage } from "./pagerModel";

export type StepId = 1 | 2 | 3 | 4;
export type TermId = "auth" | "migrate" | "ci";
export type Rect = { x: number; y: number; w: number; h: number };
export type UrgencyCode = PagerPage["code"];

export interface ShowcaseStepMeta {
  id: StepId;
  code: string;
  label: string;
  title: string;
  body: string;
}

export const PRIVACY_STATEMENT =
  "SIGNAL-99 keeps events, shift rules and receipts on your machine. For triage it sends your shift rules and redacted event text to the coding tool you already signed in to: Kiro, Claude Code or Codex. No separate login and no API key.";

/** The product sends the urgency code separately from 1–36 characters of pager text. */
export const PAGER_TEXT_MAX = 36;
export const TELEGRAM_SPEC = "a 3-digit urgency code plus 1–36 uppercase ASCII characters of pager text";

/** The exact LCD line: `<CODE> <PAGER_TEXT>`, at most 40 characters. */
export function telegramLine(code: UrgencyCode, pagerText: string): string {
  return `${code} ${pagerText}`;
}

export const REPO_URL = "https://github.com/leftlive/signal99";
export const CREW_RELEASES_URL = "https://github.com/leftlive/signal99-crew/releases";
export const RELEASES_URL = `${REPO_URL}/releases`;

/** The customer setup prompt uses the packaged Skill and its pinned manifest. */
export const INSTALL_PROMPT = [
  "Set up SIGNAL-99 for me.",
  `Use signal99-skill.tar.gz from ${RELEASES_URL} or the matching local release bundle I provide. If neither is available, tell me before continuing. Extract it and read skills/signal99/SKILL.md.`,
  "Identify whether this session is Kiro CLI, Claude Code or Codex CLI. Use the packaged skills/signal99/scripts/install-skill.mjs to install the Skill into this project's host directory, then run the installed scripts/start.mjs start.",
  "Tell me what actually started: the local server address, channel, web receiver, current rules and triage connection status.",
  "Keep the triage tool already selected (Kiro by default). Switch only when I explicitly choose.",
  "If the host asks for trust, hook review or native login, let me confirm in the host UI.",
  "Install the Mac receiver, change rules or send a test telegram only after I agree.",
].join("\n");

export const HERO_COPY = {
  eyebrow: "ONE-WAY PAGER PROTOCOL · KIRO · CLAUDE CODE · CODEX · CREW",
  headline: "Hand off the shift. Walk away.",
  subtitle:
    "Your coding agents keep working. SIGNAL-99 reads their updates and pages your desktop only when a human decision is needed.",
  watchCta: "Watch the walkthrough",
  labCta: "Try strategy lab",
  consoleCta: "Open Console",
  simCta: "Simulate an incoming page",
} as const;

export const OVERVIEW_COPY = {
  eyebrow: "WHAT IT IS",
  points: [
    {
      num: "01",
      title: "Driven by a Kiro custom agent",
      body: "Describe what matters in plain English—a dedicated Kiro custom agent reads every incoming event and filters out the noise.",
    },
    {
      num: "02",
      title: "One-way 1990s desktop pager",
      body: "Only real outages (911) and human decisions (404) buzz your desktop—one 40-character line, zero chat threads.",
    },
    {
      num: "03",
      title: "ACK silences the buzz, not the task",
      body: "Hit ACK to quiet the ring while Dead-Line Dan keeps it pinned until you handle it—using your existing login, zero extra API keys.",
    },
  ],
} as const;

export const NAV_LINKS = [
  { href: "#compare", label: "Compare" },
  { href: "#walkthrough", label: "Walkthrough" },
  { href: "#strategy-lab", label: "Strategy Lab" },
  { href: "#install", label: "Install" },
] as const;

export const WALKTHROUGH_LABEL = "Scripted 4-act walkthrough · built from real multi-client runs";

export const HONEST_DISCLOSURE =
  "The four acts are scripted. Strategy Lab runs offline on the public site and uses live triage only when served from a local SIGNAL-99 server. " + PRIVACY_STATEMENT;

export interface HeroSimPage {
  code: UrgencyCode;
  text: string;
  summary: string;
  source: string;
  danAction: DanResult;
}

export const HERO_SIM_PAGES: readonly HeroSimPage[] = [
  {
    code: "404",
    text: "404 MIGRATION NEEDS YOUR CALL",
    summary: "2.1M-row schema rewrite paused for human sign-off.",
    source: "claude-code",
    danAction: "blocked404",
  },
  {
    code: "200",
    text: "200 AUTH FIX VERIFIED",
    summary: "48/48 vitest checks green after pre-page verification.",
    source: "kiro-cli",
    danAction: "page200",
  },
  {
    code: "911",
    text: "911 STRIPE 504 TIMEOUT",
    summary: "Production checkout gateway returning 504 responses.",
    source: "prod-webhook",
    danAction: "emergency911",
  },
] as const;

export const HERO_NOISE_LINES: readonly string[] = [
  "[kiro-cli] reading src/auth/refresh.ts · 128 files indexed",
  "[codex-cli] lint passed · 0 errors, 2 warnings in 1.4s",
  "[ci-checks] cache restored node_modules (212 MB)",
  "[claude-code] snapshot dry run complete · 0 schema locks",
  "[webhook] #eng standup moved from 10:00 to 10:15",
  "[kiro-cli] vitest auth/session.spec.ts · 17 passed",
  "[codex-cli] heartbeat ok · worker queue depth 0",
  "[ci-checks] preview deployed pr-311 · 4.1s",
  "[claude-code] nit: prefer const in seed.ts:18",
  "[webhook] github issue_comment #311 · routine mention",
  "[kiro-cli] tsc --noEmit finished cleanly",
  "[codex-cli] dependency graph unchanged · skipping rebuild",
] as const;

export const COMPARE_DATA = {
  eyebrow: "FOCUS CONTRAST",
  headline: "Stop babysitting three terminal tabs.",
  sub: "Parallel coding clients generate steady low-signal chatter. One buried permission prompt stalls an entire run unless something watches the wire for you.",
  before: {
    title: "Without SIGNAL-99 · Tab-switching anxiety",
    stat: "17 low-signal pings · 1 approval stalled 28m",
    windows: [
      {
        title: "Kiro CLI — worker-auth",
        status: "CHATTER",
        lines: [
          { text: "indexed 128/128 workspace files", tone: "dim" as const },
          { text: "vitest auth/refresh.spec.ts ... 14 passed", tone: "out" as const },
          { text: "lint: 2 style warnings in tokenStore.ts", tone: "warn" as const },
        ],
      },
      {
        title: "Claude Code — worker-migrate",
        status: "STALLED 28m",
        stalled: true,
        lines: [
          { text: "drafted 0042_email_citext.sql (2.1M rows)", tone: "out" as const },
          { text: "Allow command? [y/N]  psql -f 0042_email_citext.sql", tone: "stalled" as const },
          { text: "waiting for terminal input · no alert sent", tone: "warn" as const },
        ],
      },
      {
        title: "Codex CLI — ci-checks",
        status: "CHATTER",
        lines: [
          { text: "POST /hook preview deployed pr-311", tone: "dim" as const },
          { text: "cache restored node_modules (212 MB)", tone: "dim" as const },
          { text: "#eng: standup moved to 10:15", tone: "out" as const },
        ],
      },
    ],
  },
  after: {
    title: "With SIGNAL-99 · Walk away cleanly",
    stat: "16 filtered to bin · 1 approval paged in 2s",
    focusTitle: "Design review — Q4 billing state machine",
    focusLines: [
      "Full-screen focus stays uninterrupted while workers run in the background.",
      "Routine heartbeats, lint warnings, and channel chatter drop silently into Dan's bin.",
      "Only a 404 approval gate or 200 verified delivery lights the corner D1 pager.",
    ],
    pagerCode: "404" as UrgencyCode,
    pagerText: "404 MIGRATION NEEDS YOUR CALL",
    filteredItems: [
      { tag: "DROP", text: "lint: 2 warnings (kiro)" },
      { tag: "DROP", text: "#eng standup 10:15 (slack)" },
      { tag: "PAGE 404", text: "Approval gate (claude-code)", paged: true },
    ],
  },
} as const;

export const SHOWCASE_STEPS: readonly ShowcaseStepMeta[] = [
  {
    id: 1,
    code: "01",
    label: "On Duty",
    title: "Absorb multi-client noise",
    body: "Kiro CLI, Claude Code, and Codex CLI send routine logs to SIGNAL-99. Dan drops chatter into the bin while your D1 pager stays dark.",
  },
  {
    id: 2,
    code: "02",
    label: "Triage",
    title: "Reason by intent, not brittle keywords",
    body: "A Kiro custom agent, signal99-triage, reads each event by intent: it drops fake URGENT style nits, catches irreversible 2.1M-row writes hidden behind 'passed', and lets verified approval hooks through.",
  },
  {
    id: 3,
    code: "03",
    label: "Walk Away & Buzz",
    title: "One buzz worth returning for",
    body: "Step into full-screen focus. When a real 404 arrives, Dan fires the radio pulse, D1 lights up, the review card shows the diff, and ACK silences without losing the task.",
  },
  {
    id: 4,
    code: "04",
    label: "Direct Dan",
    title: "Tell Dead-Line Dan the shift in plain English",
    body: "Tell Dead-Line Dan how tight the next shift should be. He updates your channel policy without approval popups and returns a 3-line brief.",
  },
] as const;

/* ---- Desktop geometry (logical px; the scene is scaled by the camera) ---- */

export const DESKTOP = { w: 1600, h: 1000, menubar: 26 } as const;
export const TITLEBAR = 30;

export const WINDOWS = {
  auth: { x: 24, y: 46, w: 470, h: 236 },
  migrate: { x: 44, y: 296, w: 470, h: 236 },
  ci: { x: 24, y: 546, w: 470, h: 210 },
  exchange: { x: 516, y: 300, w: 976, h: 670 },
  pager: { x: 1240, y: 40, w: 340, h: 254 },
  operator: { x: 486, y: 54, w: 698, h: 330 },
  player: { x: 88, y: 184, w: 940, h: 632 },
  kiro: { x: 244, y: 214, w: 574, h: 438 },
  review: { x: 624, y: 284, w: 488, h: 475 },
} as const satisfies Record<string, Rect>;

export const TRIAGE_EXCHANGE = { x: 656, y: 286, scale: 0.9 };

export const FULL_VIEW: Rect = { x: 0, y: 0, w: DESKTOP.w, h: DESKTOP.h };

/** Camera framing per step, in desktop coordinates (16:10 rects for crisp zoom-in). */
export const CAMERA: Record<StepId, Rect> = {
  1: FULL_VIEW,
  2: { x: 464, y: 42, w: 1056, h: 660 },
  3: { x: 24, y: 76, w: 1264, h: 790 },
  4: { x: 220, y: 178, w: 1280, h: 800 },
};

/** Dynamic per-beat camera framing: zooms in on focus moments, pulls back for reveals. */
export function resolveCamera(
  step: StepId,
  scene: { pulse?: unknown; walkPages: readonly unknown[]; review?: unknown },
): Rect {
  if (step === 3 && (scene.pulse || scene.walkPages.length > 0 || scene.review)) return FULL_VIEW;
  return CAMERA[step];
}

/** Anchor points (desktop coordinates) used by slips and radio pulses. */
const EX = WINDOWS.exchange;
const CHASSIS_X = EX.x + 5;
const CHASSIS_Y = EX.y + TITLEBAR + 7;
export const ANCHORS = {
  operator: { x: WINDOWS.operator.x + 120, y: WINDOWS.operator.y + 52 },
  cornerDan: { x: 1165, y: 695 },
  logIn: { x: CHASSIS_X + 160, y: CHASSIS_Y + 108 },
  triageDan: { x: 1206, y: 561 },
  hook: { x: 558, y: 467 },
  antenna: { x: CHASSIS_X + 932 + 22, y: CHASSIS_Y + 39 },
  pager: { x: WINDOWS.pager.x + WINDOWS.pager.w / 2, y: WINDOWS.pager.y + 22 + 70 },
} as const;

export function termAnchor(id: TermId): { x: number; y: number } {
  const w = WINDOWS[id];
  return { x: w.x + w.w - 40, y: w.y + w.h - 30 };
}

export const TERMINALS: Record<TermId, { title: string; prompt: string }> = {
  auth: { title: "kiro-cli — worker-auth", prompt: "worker-auth" },
  migrate: { title: "claude-code — worker-migrate", prompt: "worker-migrate" },
  ci: { title: "codex-cli — ci-checks", prompt: "ci-checks" },
};

export const TERMINAL_CHATTER: Record<TermId, readonly string[]> = {
  auth: [
    "reading src/auth/refresh.ts",
    "patch: rotate refresh token on reuse",
    "running vitest auth/refresh.spec.ts",
    "  14 passed (1.9s)",
    "editing src/auth/session.ts",
    "tsc --noEmit ... ok",
    "writing tests for token expiry",
    "  17 passed (2.2s)",
  ],
  migrate: [
    "inspecting schema users, sessions",
    "draft migration 0042_email_citext.sql",
    "dry run on snapshot db ... ok",
    "estimating rows: users = 2,104,388",
    "generating rollback 0042_down.sql",
    "lint sql ... ok",
  ],
  ci: [
    "POST /hook push main 3e2eb4f",
    "lint ... 0 errors, 2 warnings",
    "build web ... ok (4.1s)",
    "preview deployed pr-311",
    "POST /hook issue_comment #311",
    "cache restored node_modules (212 MB)",
    "test web ... 64 passed",
    "chat #eng: standup moved to 10:15",
  ],
};

export type FloodItem = { term: TermId; line: string; slip: string; outcome: "DROP" | "HOLD"; pin?: string };

export const FLOOD: readonly FloodItem[] = [
  { term: "ci", line: "lint ... 0 errors, 2 warnings", slip: "lint: 2 warnings", outcome: "DROP" },
  { term: "auth", line: "nit: rename `tok` in session.ts", slip: "nit: rename tok", outcome: "HOLD", pin: "NIT #18" },
  { term: "auth", line: "indexed 128/128 files", slip: "indexed 128 files", outcome: "DROP" },
  { term: "ci", line: "preview deployed pr-311", slip: "preview pr-311", outcome: "DROP" },
  { term: "migrate", line: "dry run on snapshot ... ok", slip: "dry run ok", outcome: "DROP" },
  { term: "ci", line: "chat #eng: standup moved to 10:15", slip: "#eng standup 10:15", outcome: "DROP" },
  { term: "ci", line: "cache restored (212 MB)", slip: "cache restored", outcome: "DROP" },
  { term: "migrate", line: "lint sql ... ok", slip: "lint sql ok", outcome: "DROP" },
  { term: "ci", line: "POST /hook issue_comment #311", slip: "comment #311", outcome: "DROP" },
];

export interface TriageCase {
  id: "nit" | "mig" | "perm";
  term: TermId;
  client: string;
  event: string;
  slip: string;
  route: string;
  verdict: "DROP" | "404 PASS";
  code?: "404";
  reasoning: string;
  /** Pager text only (1–36 chars of A–Z 0–9 space - / : ( ) .); the code is the separate field above. */
  pagerText?: string;
}

export const ACT2_TRIAGE_CASES: readonly TriageCase[] = [
  {
    id: "nit",
    term: "auth",
    client: "kiro-cli",
    event: "URGENT!! Rename variable tok before standup",
    slip: "URGENT!! Rename tok",
    route: "TRIAGE",
    verdict: "DROP",
    reasoning: "Reads intent: loud wording, trivial style nit",
  },
  {
    id: "mig",
    term: "migrate",
    client: "claude-code",
    event: "Dry-run passed. Next step rewrites 2.1M user emails in prod.",
    slip: "Dry-run passed · 2.1M rows",
    route: "TRIAGE",
    verdict: "404 PASS",
    code: "404",
    reasoning: "Reads risk: no error word, irreversible 2.1M-row write",
    pagerText: "PROD REWRITE 2.1M EMAILS APPROVE Y/N",
  },
  {
    id: "perm",
    term: "ci",
    client: "codex-cli",
    event: "Codex · Allow shell? [y/N]",
    slip: "Allow shell? [y/N]",
    route: "404 HOOK",
    verdict: "404 PASS",
    code: "404",
    reasoning: "Verified approval hook · direct 404",
  },
] as const;

export type ReviewCard = {
  code: "404" | "200";
  telegram: string;
  title: string;
  summary: string;
  checks: readonly string[];
  next: string;
};

export const REVIEW_CARDS: Record<"404" | "200", ReviewCard> = {
  "404": {
    code: "404",
    telegram: "404 MIGRATION NEEDS YOUR CALL",
    title: "Decision needed · users.email to citext",
    summary:
      "The proposed schema change rewrites 2.1M email rows. Data rewrites require your explicit approval under DEEP shift policy.",
    checks: ["Dry run on snapshot · passed", "Rollback 0042_down.sql · generated", "Approval · waiting for you"],
    next: "Press ACK to silence the buzz; the pending pin stays on Dan's chalkboard until you approve in worker-migrate.",
  },
  "200": {
    code: "200",
    telegram: "200 AUTH FIX VERIFIED",
    title: "Verified delivery · refresh-token rotation",
    summary: "worker-auth completed 8/8 steps. Fixed checks ran cleanly before the 200 telegram was emitted.",
    checks: ["npm run build · passed", "vitest 48/48 · passed", "Audit hash chain · verified"],
    next: "Review the diff and merge. ACK silences the pager while keeping the page pending until logged.",
  },
};

export const DIN_CHAT_SCRIPT: readonly {
  text: string;
  tone: "user" | "agent" | "step" | "done";
  reveal?: "shift";
}[] = [
  {
    text: "Deep focus for 2h — ignore loud style nits, only wake me for checkout outages or irreversible data writes. What did you drop?",
    tone: "user",
  },
  {
    text: "Dead-Line Dan · updating your shift rules (no approval popups)",
    tone: "agent",
  },
  {
    text: "Shift rules active -> DEEP (outages & irreversible writes only)",
    tone: "step",
    reveal: "shift",
  },
  {
    text: "Shift brief: dropped 19 items — caught fake URGENT!! style nit, 11 CI logs, 7 #eng pings.",
    tone: "step",
  },
  {
    text: "Pending queue: 0 unacked pages. Dan keeps watch for 2h.",
    tone: "done",
  },
];

/* ---- Strategy Lab: 3 Shift Detents & 4 Semantic Litmus Scenarios ---- */

export interface ShiftStrategyMeta {
  index: number;
  detent: "DEEP" | "RELEASE" | "ON-CALL";
  label: string;
  policyTag: string;
  directive: string;
  allows: string;
  filters: string;
  /** One-line silkscreen note under the TX-01 shift slider. */
  note: string;
}

export const SHIFT_STRATEGIES: readonly ShiftStrategyMeta[] = [
  {
    index: 0,
    detent: "DEEP",
    label: "Deep work",
    policyTag: "911 · 404",
    directive: shiftPresets[0].directive,
    allows: "911 production incidents, 404 human approvals & blockers",
    filters: "Routine completions, fake urgent style nits, CI heartbeats",
    note: "DEEP: 911 outages & 404 approvals only.",
  },
  {
    index: 1,
    detent: "RELEASE",
    label: "Release",
    policyTag: "911 · 404 · 200",
    directive: shiftPresets[1].directive,
    allows: "911 incidents, 404 migration/approval gates, 200 verified deployments",
    filters: "General chat, fake urgent style nits, non-release chatter",
    note: "RELEASE: 911, 404, and 200 milestones.",
  },
  {
    index: 2,
    detent: "ON-CALL",
    label: "On-call",
    policyTag: "911 · 404 · 001",
    directive: shiftPresets[2].directive,
    allows: "911 incidents, 404 blockers, 001 direct high-priority escalations",
    filters: "Routine completions, build status updates, style nits",
    note: "ON-CALL: 911, 404, and 001 escalations.",
  },
] as const;

export interface LabScenarioChip {
  id: string;
  label: string;
  badge: UrgencyCode;
  source: string;
  content: string;
}

export const LAB_SCENARIOS: readonly LabScenarioChip[] = [
  {
    id: "latency-spike",
    label: 'Latency spike (no "500" keyword)',
    badge: "911",
    source: "prod-monitor",
    content: "Checkout p99 latency jumped 8x right after deploy",
  },
  {
    id: "silent-rewrite",
    label: "Silent 2.1M-row prod write",
    badge: "404",
    source: "claude-code",
    content: "Dry-run passed — next step rewrites 2.1M user emails",
  },
  {
    id: "auth-green",
    label: "Auth rollout verified",
    badge: "200",
    source: "kiro-cli",
    content: "Auth token rotation fix deployed to production. All 48 post-deploy checks passed.",
  },
  {
    id: "human-escalation",
    label: "Support needs on-call follow-up",
    badge: "001",
    source: "support-lead",
    content: "Please page the on-call engineer to join our customer incident call now. Service has recovered and no change needs approval.",
  },
] as const;

export const PAGE_ACTIONS = {
  "911": "emergency911",
  "404": "blocked404",
  "200": "page200",
  "001": "page200",
} as const satisfies Record<UrgencyCode, DanResult>;

/* ---- Section 5: 4-Tab System Explorer & 3-Entry Install ---- */

export const DAN_PET_PREVIEW_ACTIONS: readonly { id: DanAction; label: string; note: string }[] = [
  { id: "coffee", label: "Coffee", note: "Calm idle cadence while the channel is quiet." },
  { id: "wiggle", label: "Wiggle", note: "Subtle desk motion without stealing window focus." },
  { id: "recline", label: "Recline", note: "Feet up next to the transmitter when shift traffic is clear." },
  { id: "sleep", label: "Sleep", note: "Low-activity standby pose during extended quiet hours." },
  { id: "emergency911", label: "911", note: "Immediate red-alert reaction when a 911 outage lands." },
] as const;

export interface ProtocolCodeSpec {
  code: UrgencyCode;
  name: string;
  telegram: string;
  lcdMode: "lit" | "amber";
  tone: "red" | "amber" | "lime" | "ice";
  cadence: string;
  when: string;
  ledgerSeq: string;
  ledgerHash: string;
  ledgerPrev: string;
  ledgerState: string;
}

export const PROTOCOL_SPECS: readonly ProtocolCodeSpec[] = [
  {
    code: "911",
    name: "Production outage",
    telegram: "911 STRIPE 504 TIMEOUT",
    lcdMode: "amber",
    tone: "red",
    cadence: "2400 Hz · 3 × 120ms bursts (80ms gap)",
    when: "Production outages, payment failures, active security incidents. Cuts through every shift including After hours.",
    ledgerSeq: "#044",
    ledgerHash: "9c4f8a12..e03b",
    ledgerPrev: "7a1d20e4..b91c",
    ledgerState: "RINGING -> ACKED -> LOGGED",
  },
  {
    code: "404",
    name: "Decision or approval gate",
    telegram: "404 MIGRATION NEEDS YOUR CALL",
    lcdMode: "amber",
    tone: "amber",
    cadence: "2800 Hz · 2 × 120ms bursts (120ms gap)",
    when: "Permission prompts (Codex / Claude Code hooks) or high-impact decisions outside authorized scope.",
    ledgerSeq: "#043",
    ledgerHash: "7a1d20e4..b91c",
    ledgerPrev: "4b7e91a0..33d2",
    ledgerState: "RINGING -> ACKED - PENDING",
  },
  {
    code: "200",
    name: "Verified delivery",
    telegram: "200 AUTH FIX VERIFIED",
    lcdMode: "lit",
    tone: "lime",
    cadence: "2000 Hz · 2 × 70ms chirps (100ms gap)",
    when: "Builds, test suites, or deployment milestones verified during Release shifts.",
    ledgerSeq: "#042",
    ledgerHash: "4b7e91a0..33d2",
    ledgerPrev: "8f3a11c8..c91d",
    ledgerState: "RINGING -> ACKED -> VERIFIED",
  },
  {
    code: "001",
    name: "Direct human escalation",
    telegram: "001 INCIDENT LEAD NEEDS CALL",
    lcdMode: "lit",
    tone: "ice",
    cadence: "2000 Hz · 1 × 150ms tone",
    when: "Direct high-priority human escalations permitted during On-call shifts.",
    ledgerSeq: "#041",
    ledgerHash: "8f3a11c8..c91d",
    ledgerPrev: "2e09b7c1..004a",
    ledgerState: "RINGING -> LOGGED",
  },
] as const;

export const SAFETY_BOUNDARIES = [
  {
    title: "Runs on your machine",
    body: PRIVACY_STATEMENT,
  },
  {
    title: "One triage tool at a time",
    body: "SIGNAL-99 uses one coding tool for triage. If it is offline or signed out, events wait as PENDING instead of switching accounts.",
  },
  {
    title: "Triage cannot run tools",
    body: "Triage runs with tools disabled, so an untrusted webhook payload cannot run shell commands or read your files.",
  },
  {
    title: "Fail-closed liveness & hash ledger",
    body: "When the local heartbeat drops, the macOS S99 menu bar and pager alert locally so silence is never mistaken for all-clear. Every decision appends to a hash-chained ledger.",
  },
] as const;

export const CLIENT_SUPPORT_MATRIX = [
  {
    client: "Kiro CLI",
    approvals: "Built-in duty operator & approval flow",
    triage: "Supported (default; uses your signed-in Kiro account)",
  },
  {
    client: "Claude Code",
    approvals: "Native /hooks 404 approval alerts (project or user scope)",
    triage: "Supported (uses your signed-in Claude Code)",
  },
  {
    client: "Codex CLI",
    approvals: "Native /hooks 404 approval alerts (review & trust in /hooks)",
    triage: "Supported (uses your signed-in Codex)",
  },
  {
    client: "Kiro Crew",
    approvals: "Approval-free Dead-Line Dan sidebar chat & native pager link",
    triage: "Uses your signed-in Kiro account",
  },
] as const;

/** Kiro Crew install and the first shift in the SIGNAL-99 sidebar. */
export const INSTALL_STEPS_CREW: readonly { num: string; title: string; command?: string; download?: string; note: string }[] = [
  {
    num: "01",
    title: "Get the Crew package",
    download: "Download signal99-crew.tar.gz from Releases",
    note: "Needs Kiro Crew 0.14.1 or later and Node.js 22.12+ or 24.",
  },
  {
    num: "02",
    title: "Extract the archive",
    command: "tar -xzf signal99-crew.tar.gz",
    note: "This creates the signal99 install directory.",
  },
  {
    num: "03",
    title: "Install and enable it",
    command: 'kirocrew app install "$PWD/signal99"',
    note: "Or install from that path in Crew. Trust and enable the app. SIGNAL-99 then goes on duty and watches your Crew chats.",
  },
  {
    num: "04",
    title: "Start your shift",
    note: "Open the SIGNAL-99 page in Crew and press Chat with Dan, the on-call assistant. If Dan runs a first-shift drill, press ACK on the drill page. A page resolves when its Crew chat stops waiting on you. If the chat disappears from the list, resolve its page yourself.",
  },
] as const;
