/**
 * Scene director for /showcase 4-Act Walkthrough: desktop state (multi-client terminals,
 * exchange log, local triage matrix, slips in flight, D1 pager replica, Dead-Line Dan chat).
 */
import type { BoardEntry } from "../components/Chalkboard";
import type { DanCall, DanResult } from "./danMotion";
import type { PagerPage } from "./pagerModel";
import {
  ACT2_TRIAGE_CASES,
  ANCHORS,
  DIN_CHAT_SCRIPT,
  FLOOD,
  REVIEW_CARDS,
  TERMINAL_CHATTER,
  telegramLine,
  termAnchor,
  type StepId,
  type TermId,
} from "./showcaseModel";

export type LineTone = "out" | "dim" | "ok" | "warn" | "err" | "ask" | "reply" | "cmd";
export type TermLine = { id: number; text: string; tone: LineTone };
export type TermState = { lines: TermLine[]; waiting: boolean };
export type Code = PagerPage["code"];
export type Outcome = "DROP" | "HOLD" | "HANDLE" | "PAGE";
export type LogRow = {
  id: number;
  source: string;
  text: string;
  tag: string;
  code?: Code;
  outcome?: Outcome;
  pending: boolean;
  at: string;
  pageState?: PagerPage["state"];
};
export type Point = { x: number; y: number };
export type Slip = {
  id: number;
  kind: "in" | "prompt" | "reply" | "handoff";
  from: Point;
  to: Point;
  label: string;
  duration: number;
};
export type WalkPage = { id: number; code: "404" | "200"; text: string; state: "ringing" | "acked" };
export type Decision = { badge: string; tone: "neutral" | Code; text: string; mode: string };
export type KiroLine = { id: number; text: string; tone: "user" | "agent" | "step" | "done"; busy?: boolean };
export type Visible = { terms: boolean; exchange: boolean; pager: boolean; s99: boolean; kiro: boolean };

export interface SceneState {
  terms: Record<TermId, TermState>;
  log: LogRow[];
  slips: Slip[];
  pulse?: { id: number; code: Code };
  dim: boolean;
  triageStep?: number; // 0 = idle, 1 = Fake URGENT DROP, 2 = 2.1M rewrite 404, 3 = Codex hook 404
  triageReasoning?: number; // 0 = idle, 1..3 = subagent reasoning lines revealed
  triageHighlight?: "nit" | "mig" | "perm";
  minimized?: boolean;
  pins: BoardEntry[];
  binned: number;
  decision: Decision;
  walkPages: WalkPage[];
  review?: "404" | "200";
  show: Visible;
  kiro: KiroLine[];
  shiftPos: number;
  workers: { auth: "run" | "wait"; migrate: "run" | "wait"; ci: "run" | "wait" };
}

let uid = 1;
const nextId = () => uid++;
const TERM_LIMIT = 10;
const LOG_LIMIT = 9;
export const SLIP_MS = 980;
export const PULSE_MS = 1200;

function clock(): string {
  return new Date().toISOString().slice(11, 16) + "Z";
}

function seedTerm(lines: [string, LineTone][]): TermState {
  return { lines: lines.map(([text, tone]) => ({ id: nextId(), text, tone })), waiting: false };
}

const ALL_VISIBLE: Visible = { terms: true, exchange: true, pager: true, s99: true, kiro: false };

export function scriptedPin(label: string, detail: string, status = "Pending on Dan's board"): BoardEntry {
  return { id: label, label, mark: label.replace(/^NIT\s+/, "").slice(0, 8), detail, status };
}

export function initialScene(step: StepId): SceneState {
  const isAct4 = step === 4;
  return {
    terms: {
      auth: seedTerm([
        ["$ kiro-cli chat --agent worker-auth", "cmd"],
        ["task: rotate refresh token on reuse", "dim"],
        ["[1/8] reproduce reuse bug ... done", "ok"],
        ["reading src/auth/refresh.ts", "out"],
      ]),
      migrate: seedTerm([
        ["$ claude --session worker-migrate", "cmd"],
        ["task: users.email to citext (2.1M rows)", "dim"],
        ["drafted 0042_email_citext.sql", "out"],
        ["dry run on snapshot db ... ok", "ok"],
      ]),
      ci: seedTerm([
        ["$ codex --watch ci-checks", "cmd"],
        ["relay: github webhooks + shell approvals", "dim"],
        ["POST /hook push main 3e2eb4f", "out"],
        ["build web ... ok (4.1s)", "out"],
      ]),
    },
    log: isAct4
      ? [
          { id: nextId(), source: "codex-cli", text: "build web ok (4.1s)", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
          { id: nextId(), source: "kiro-cli", text: "lint: 2 style warnings", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
          { id: nextId(), source: "slack", text: "#eng standup 10:15", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
        ]
      : step === 2
        ? [
            { id: nextId(), source: "codex-cli", text: "build web ok (4.1s)", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
          ]
        : [
            { id: nextId(), source: "codex-cli", text: "build web ok (4.1s)", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
            { id: nextId(), source: "kiro-cli", text: "14 auth specs green", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
            { id: nextId(), source: "slack", text: "#random: lunch poll", tag: "DROP", outcome: "DROP", pending: false, at: clock() },
          ],
    slips: [],
    dim: false,
    triageStep: step === 2 ? 0 : undefined,
    triageReasoning: step === 2 ? 0 : undefined,
    triageHighlight: undefined,
    pins: [scriptedPin("NIT #17", "Review seed utility cleanup after the shift. Non-blocking.")],
    binned: isAct4 ? 19 : 23,
    decision: isAct4
      ? { badge: "RELEASE", tone: "neutral", text: "Dead-Line Dan is listening for shift commands", mode: "DIRECT" }
      : { badge: "STANDBY", tone: "neutral", text: "Watching Kiro, Claude Code, and Codex", mode: "DEEP" },
    walkPages: [],
    show: isAct4 ? { terms: false, exchange: true, pager: true, s99: true, kiro: true } : { ...ALL_VISIBLE },
    kiro: [],
    shiftPos: isAct4 ? 1 : 0,
    workers: { auth: "run", migrate: "run", ci: "run" },
  };
}

export function acknowledgeWalkPage(scene: SceneState): SceneState {
  const [page, ...remaining] = scene.walkPages;
  if (page?.state !== "ringing") return scene;
  const card = REVIEW_CARDS[page.code];
  const label = page.code === "404" ? "404 MIGRATION" : card.telegram;
  return {
    ...scene,
    dim: false,
    pulse: undefined,
    walkPages: [{ ...page, state: "acked" }, ...remaining],
    pins: [
      scriptedPin(label, card.summary, "ACKED · waiting on your call"),
      ...scene.pins.filter((pin) => pin.id !== label),
    ].slice(0, 5),
  };
}

export class Cancelled extends Error {}

type Update = (fn: (s: SceneState) => SceneState) => void;
export interface DirectorDeps {
  update: Update;
  beginDan: (call: DanCall) => void;
  resolveDan: (id: string, action: DanResult, hold?: boolean) => Promise<boolean>;
  get: () => SceneState;
  isPaused: () => boolean;
}

export interface Ctx {
  state(): SceneState;
  wait(ms: number): Promise<void>;
  alive(): boolean;
  set(patch: Partial<SceneState> | ((s: SceneState) => Partial<SceneState>)): void;
  print(term: TermId, text: string, tone?: LineTone): void;
  ask(term: TermId, text: string): void;
  send(term: TermId, slip: string, row: Omit<LogRow, "id" | "pending" | "at">): Promise<number>;
  transfer(kind: Slip["kind"], from: Point, to: Point, label: string): Promise<void>;
  resolve(rowId: number, patch: Partial<LogRow>): void;
  beginDan(label: string, rowId?: number): number;
  resolveDan(id: number, action: DanResult, hold?: boolean): Promise<void>;
  pulse(code: Code, holdFocus?: boolean): Promise<void>;
  page(code: "404" | "200"): Promise<void>;
  spawn(fn: () => Promise<void>): void;
}

export function createCtx(deps: DirectorDeps): { ctx: Ctx; cancel: () => void } {
  let cancelled = false;
  const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  const guard = () => {
    if (cancelled) throw new Cancelled();
  };
  const update: Update = (fn) => {
    if (!cancelled) deps.update(fn);
  };

  function rawWait(ms: number): Promise<void> {
    if (cancelled) return Promise.reject(new Cancelled());
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (cancelled) reject(new Cancelled());
        else resolve();
      }, ms);
      timers.set(t, () => reject(new Cancelled()));
    });
  }

  const ctx: Ctx = {
    alive: () => !cancelled,
    state: () => deps.get(),
    async wait(ms) {
      let remaining = ms;
      while (remaining > 0) {
        guard();
        if (deps.isPaused()) {
          await rawWait(120);
          continue;
        }
        const chunk = Math.min(remaining, 120);
        await rawWait(chunk);
        remaining -= chunk;
      }
      while (deps.isPaused()) {
        guard();
        await rawWait(120);
      }
    },
    set(patch) {
      update((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) }));
    },
    print(term, text, tone = "out") {
      update((s) => {
        const t = s.terms[term];
        if (t.lines.at(-1)?.text === text && t.lines.at(-1)?.tone === tone) return s;
        const lines = [...t.lines, { id: nextId(), text, tone }].slice(-TERM_LIMIT);
        return {
          ...s,
          terms: {
            ...s.terms,
            [term]: { lines, waiting: tone === "ask" ? true : tone === "reply" ? false : t.waiting },
          },
        };
      });
    },
    ask(term, text) {
      ctx.print(term, text, "ask");
      update((s) => ({ ...s, workers: { ...s.workers, [term]: "wait" } }));
    },
    async send(term, label, row) {
      await ctx.transfer("in", termAnchor(term), ANCHORS.logIn, label);
      const id = nextId();
      update((s) => ({ ...s, log: [{ ...row, id, pending: true, at: clock() }, ...s.log].slice(0, LOG_LIMIT) }));
      ctx.beginDan(label, id);
      return id;
    },
    async transfer(kind, from, to, label) {
      guard();
      const slip: Slip = { id: nextId(), kind, from, to, label, duration: SLIP_MS };
      update((s) => ({ ...s, slips: [...s.slips, slip] }));
      try {
        await ctx.wait(SLIP_MS);
      } finally {
        update((s) => ({ ...s, slips: s.slips.filter((x) => x.id !== slip.id) }));
      }
    },
    resolve(rowId, patch) {
      update((s) => ({ ...s, log: s.log.map((r) => (r.id === rowId ? { ...r, ...patch, pending: false } : r)) }));
    },
    beginDan(label, rowId = nextId()) {
      guard();
      deps.beginDan({ id: `script-${rowId}`, label, source: "script" });
      return rowId;
    },
    async resolveDan(id, action, hold) {
      guard();
      await deps.resolveDan(`script-${id}`, action, hold);
      guard();
    },
    async pulse(code, holdFocus) {
      const id = nextId();
      update((s) => ({ ...s, pulse: { id, code }, dim: true }));
      try {
        await ctx.wait(PULSE_MS);
      } finally {
        update((s) => (s.pulse?.id === id ? { ...s, pulse: undefined } : s));
      }
      await ctx.wait(420);
      if (!holdFocus) update((s) => ({ ...s, dim: false }));
    },
    async page(code) {
      await Promise.all([
        ctx.pulse(code, true),
        ctx.wait(PULSE_MS).then(() =>
          update((s) => ({
            ...s,
            walkPages: [{ id: nextId(), code, text: REVIEW_CARDS[code].telegram, state: "ringing" as const }, ...s.walkPages].slice(0, 3),
          })),
        ),
      ]);
    },
    spawn(fn) {
      fn().catch((err) => {
        if (!(err instanceof Cancelled)) console.warn(err);
      });
    },
  };

  return {
    ctx,
    cancel() {
      cancelled = true;
      for (const [timer, reject] of timers) {
        clearTimeout(timer);
        reject();
      }
      timers.clear();
    },
  };
}

/* ------------------------------ 4-Act Timelines ------------------------------ */

const jitter = (base: number, spread: number) => base + Math.round(Math.random() * spread);

async function chatter(ctx: Ctx, term: TermId, offset: number) {
  const lines = TERMINAL_CHATTER[term];
  let i = offset % lines.length;
  await ctx.wait(jitter(250, 700));
  for (;;) {
    if (!ctx.state().terms[term].waiting) {
      ctx.print(term, lines[i % lines.length], lines[i % lines.length].startsWith("  ") ? "dim" : "out");
      i++;
    }
    await ctx.wait(jitter(1400, 1100));
  }
}

async function dropItem(ctx: Ctx, index: number) {
  const item = FLOOD[index % FLOOD.length];
  ctx.print(item.term, item.line, item.outcome === "HOLD" ? "warn" : "out");
  const source = item.term === "ci" ? "codex-cli" : item.term === "migrate" ? "claude-code" : "kiro-cli";
  const row = await ctx.send(item.term, item.slip, { source, text: item.slip, tag: "..." });
  await ctx.wait(280);
  if (item.outcome === "DROP") {
    await ctx.resolveDan(row, "drop");
    ctx.resolve(row, { tag: "DROP", outcome: "DROP" });
    ctx.set((s) => ({
      binned: s.binned + 1,
      decision: { badge: "DROP", tone: "neutral", text: `${item.slip} · routine, binned`, mode: "DEEP" },
    }));
  } else {
    await ctx.resolveDan(row, "held");
    ctx.resolve(row, { tag: "HOLD", outcome: "HOLD" });
    ctx.set((s) => ({
      pins: [...s.pins.filter((p) => p.id !== item.pin), scriptedPin(item.pin ?? "NIT", item.line)].slice(-5),
      decision: { badge: "HOLD", tone: "neutral", text: `${item.slip} · pinned for review`, mode: "DEEP" },
    }));
  }
}

/** Act 01: Multi-client noise flood binned silently. */
export async function floodLoop(ctx: Ctx) {
  ctx.spawn(() => chatter(ctx, "auth", 0));
  ctx.spawn(() => chatter(ctx, "migrate", 2));
  ctx.spawn(() => chatter(ctx, "ci", 1));
  await ctx.wait(260);
  for (let i = 0; ; i++) {
    await dropItem(ctx, i);
    await ctx.wait(i % FLOOD.length === FLOOD.length - 1 ? 1800 : 650);
  }
}

/** Act 02: Kiro custom subagent (signal99-triage) reasoning by intent & risk vs keyword rules. */
export async function triageLoop(ctx: Ctx) {
  ctx.set({ triageStep: 0, triageReasoning: 0, triageHighlight: undefined });
  await ctx.wait(360);

  // Beat 1: Fake "URGENT!!" style nit -> subagent reads intent -> DROP
  const c1 = ACT2_TRIAGE_CASES[0];
  ctx.print(c1.term, c1.event, "warn");
  const r1 = ctx.beginDan(c1.slip);
  ctx.set({ triageHighlight: "nit", decision: { badge: "LISTENING", tone: "neutral", text: "Fake urgency enters signal99-triage", mode: "SUBAGENT" } });
  await ctx.transfer("prompt", termAnchor(c1.term), ANCHORS.operator, c1.slip);
  ctx.set({ triageReasoning: 1 });
  await ctx.wait(520);
  ctx.set({ triageStep: 1 });
  await ctx.wait(420);
  await ctx.transfer("handoff", ANCHORS.operator, ANCHORS.triageDan, "DROP · trivial style nit");
  await ctx.resolveDan(r1, "drop");
  ctx.set((s) => ({
    binned: s.binned + 1,
    decision: { badge: "DROP", tone: "neutral", text: 'Fake "URGENT!!" style nit · dropped by subagent', mode: "SUBAGENT" },
    log: [{ id: nextId(), source: c1.client, text: c1.slip, tag: "DROP", outcome: "DROP" as const, pending: false, at: clock() }, ...s.log].slice(0, LOG_LIMIT),
  }));
  await ctx.wait(950);

  // Beat 2: Silent 2.1M-row prod write ("Dry-run passed...") -> subagent reads risk -> 404 PASS + a pager-safe telegram
  const c2 = ACT2_TRIAGE_CASES[1];
  const c2Telegram = telegramLine("404", c2.pagerText ?? "");
  ctx.ask(c2.term, c2.event);
  const r2 = ctx.beginDan(c2.slip);
  ctx.set({ triageHighlight: "mig", decision: { badge: "LISTENING", tone: "neutral", text: "Production rewrite enters signal99-triage", mode: "SUBAGENT" } });
  await ctx.transfer("prompt", termAnchor(c2.term), ANCHORS.operator, c2.slip);
  ctx.set({ triageReasoning: 2 });
  await ctx.wait(560);
  ctx.set({ triageStep: 2 });
  await ctx.wait(460);
  await ctx.transfer("handoff", ANCHORS.operator, ANCHORS.triageDan, c2Telegram);
  await ctx.resolveDan(r2, "blocked404");
  ctx.set((s) => ({
    decision: { badge: "404 PASS", tone: "404", text: c2Telegram, mode: "SUBAGENT" },
    log: [{ id: nextId(), source: c2.client, text: c2Telegram, tag: "404", code: "404" as const, outcome: "PAGE" as const, pending: false, at: clock() }, ...s.log].slice(0, LOG_LIMIT),
  }));
  await ctx.wait(1050);

  // Beat 3: The verified hook sends its decision straight to Dan.
  const c3 = ACT2_TRIAGE_CASES[2];
  ctx.ask(c3.term, c3.event);
  const r3 = ctx.beginDan(c3.slip);
  ctx.set({ triageHighlight: "perm", decision: { badge: "LISTENING", tone: "neutral", text: "Verified Codex shell approval received", mode: "HOOK" } });
  await ctx.transfer("prompt", termAnchor(c3.term), ANCHORS.hook, c3.slip);
  ctx.set({ triageReasoning: 3 });
  await ctx.wait(480);
  ctx.set({ triageStep: 3 });
  await ctx.wait(420);
  await ctx.transfer("handoff", ANCHORS.hook, ANCHORS.triageDan, "404 HOOK · Direct to Dan");
  await ctx.resolveDan(r3, "blocked404", true);
  ctx.set((s) => ({
    decision: { badge: "404 PASS", tone: "404", text: "Codex permission request · verified 404 hook", mode: "HOOK" },
    log: [{ id: nextId(), source: c3.client, text: c3.event, tag: "404", code: "404" as const, outcome: "PAGE" as const, pending: false, at: clock() }, ...s.log].slice(0, LOG_LIMIT),
  }));
}

/** Act 03: Full-screen break focus -> corner Dan wakes -> 404 D1 buzz -> Review Card & ACK pin. */
export async function buzzLoop(ctx: Ctx) {
  ctx.ask("migrate", "Rewrite 2.1M users.email rows to citext? (y/n)");
  await ctx.wait(420);
  ctx.set({ minimized: true });
  await ctx.wait(1100);
  const wake = ctx.beginDan("404 MIGRATION");
  await ctx.wait(1600);
  await ctx.resolveDan(wake, "blocked404", true);
  ctx.set({ decision: { badge: "404 PASS", tone: "404", text: "Migration approval pending", mode: "PAGE" } });
  await ctx.page("404");
}

/** Act 04: Tell Dead-Line Dan the shift in plain English -> direct shift change (no modal popups) + 3-line brief. */
export async function dinCommandLoop(ctx: Ctx, reduced: () => boolean) {
  await ctx.wait(320);
  for (const line of DIN_CHAT_SCRIPT) {
    const id = nextId();
    const busy = line.tone === "step";
    ctx.set((s) => ({
      kiro: [...s.kiro, { id, text: line.text, tone: line.tone, busy }],
    }));
    await ctx.wait(reduced() ? 300 : line.tone === "user" ? 1000 : 850);
    if (busy) {
      ctx.set((s) => ({
        kiro: s.kiro.map((k) => (k.id === id ? { ...k, busy: false } : k)),
      }));
    }
    if (line.reveal === "shift") {
      ctx.set({
        shiftPos: 0,
        decision: { badge: "DEEP ACTIVE", tone: "200", text: "Only 911 outages & 404 approvals active", mode: "DEAD-LINE DAN" },
      });
    }
    await ctx.wait(reduced() ? 220 : 420);
  }
}

export function scriptFor(step: StepId, reduced: () => boolean): (ctx: Ctx) => Promise<void> {
  switch (step) {
    case 1:
      return floodLoop;
    case 2:
      return triageLoop;
    case 3:
      return buzzLoop;
    case 4:
      return (ctx) => dinCommandLoop(ctx, reduced);
  }
}
