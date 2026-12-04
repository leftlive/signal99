import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { readQueuedSignal, setPageGate } from "./analysis-queue.js";
import { CREW_SESSION_SOURCE, CREW_SESSION_SENDER, crewWaitText, crewWatchKey, isCrewSession } from "./crew-session-signal.js";
import { broadcastPage } from "./page-routes.js";
import { getPage, listPages, resolvePage } from "./pages.js";
import { ingestSignal } from "./signal-ingest.js";
import { getOrCreateChannel } from "./store.js";

// Crew session watch. The sidebar and the Crew background window read the
// owner's session list (GET /api/chat/slots, declared in the app manifest) and
// post it here. A cheap mechanical filter picks the sessions whose state may
// need the user; only those go to ordinary triage, once per wait. When a
// session stops waiting, its page resolves as done.

export const PAGER_SLOT = "signal99-pager-dan-prototype";
const PAGER_AGENT = "signal99-pager-sender";
const SKIP_PREFIXES = ["signal99-", "cron-", "workflow-", "hook:", "task-review-"];
const STALL_MS = 30 * 60 * 1000;
const RECENT_MS = 24 * 60 * 60 * 1000;
const MAX_SUBMITS_PER_ROUND = 8;
const KEY_RE = /^[A-Za-z0-9._:-]{1,193}$/;

export type SlotView = {
  key: string;
  title?: string;
  agent?: string;
  mode?: string;
  running?: boolean;
  waiting_for_input?: boolean;
  needs_input?: boolean;
  pending_approval?: boolean;
  has_options?: boolean;
  interrupted?: boolean;
  unread_failed?: boolean;
  last_message?: string;
  last_agent_ts?: string;
  last_activity_ts?: string;
  turn_gen?: string;
  turn?: number;
};

export type WaitState = "approval" | "question" | "error" | "waiting" | "stalled";

type Wait = { waitId: string; state: WaitState; signalId?: string; title: string; counted?: boolean };

export type WatchState = {
  on: boolean;
  ignored: string[];
  announced: boolean;
  binned: number;
  paged: number;
  waits: Record<string, Wait>;
  watching: number;
  lastRound?: string;
};

const fresh = (): WatchState => ({ on: true, ignored: [], announced: false, binned: 0, paged: 0, waits: {}, watching: 0 });

/** What the user would call the state, or null when nothing may need them. */
export function classify(slot: SlotView, now = Date.now()): WaitState | null {
  if (slot.pending_approval) return "approval";
  if (slot.needs_input || slot.has_options) return "question";
  if (slot.unread_failed || slot.interrupted) return "error";
  const activity = Date.parse(slot.last_activity_ts ?? slot.last_agent_ts ?? "");
  if (slot.running) return Number.isFinite(activity) && now - activity > STALL_MS ? "stalled" : null;
  if (slot.waiting_for_input && slot.last_agent_ts) return "waiting";
  return null;
}

export function isWatched(slot: SlotView, ignored: string[]): boolean {
  if (!KEY_RE.test(slot.key) || slot.key === PAGER_SLOT || slot.agent === PAGER_AGENT) return false;
  if (SKIP_PREFIXES.some((prefix) => slot.key.startsWith(prefix)) || slot.mode) return false;
  const title = (slot.title ?? "").toLowerCase();
  return !ignored.some((entry) => slot.key === entry || (entry.length > 0 && title.includes(entry.toLowerCase())));
}

export function eventText(slot: SlotView, state: WaitState): string {
  const title = (slot.title ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const last = (slot.last_message ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
  return crewWaitText[state] + (title ? ` Title: "${title}".` : "") +
    (last ? ` Recent preview: "${last}".` : "");
}

const waitIdOf = (slot: SlotView) => `${slot.key}@${slot.last_agent_ts || slot.turn_gen || slot.turn || ""}`;

function cleanSlot(raw: unknown): SlotView | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.key !== "string" || !KEY_RE.test(r.key)) return null;
  const str = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : undefined);
  const bool = (value: unknown) => value === true;
  return {
    key: r.key, title: str(r.title, 200), agent: str(r.agent, 128), mode: str(r.mode, 64),
    running: bool(r.running), waiting_for_input: bool(r.waiting_for_input), needs_input: bool(r.needs_input),
    pending_approval: bool(r.pending_approval), has_options: bool(r.has_options), interrupted: bool(r.interrupted),
    unread_failed: bool(r.unread_failed), last_message: str(r.last_message, 240),
    last_agent_ts: str(r.last_agent_ts, 64), last_activity_ts: str(r.last_activity_ts, 64),
    turn_gen: str(r.turn_gen, 64), turn: typeof r.turn === "number" ? r.turn : undefined,
  };
}

function sessionLink(origin: string | undefined, key: string): string | undefined {
  if (!origin) return undefined;
  try {
    const url = new URL(origin);
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname) || !/^https?:$/.test(url.protocol)) return undefined;
    return `${url.origin}/chat?sid=${encodeURIComponent(key)}`;
  } catch { return undefined; }
}

export function createWatch(dataDir: string, channel: string, upgradedFrom021 = false) {
  const file = join(dataDir, "session-watch.json");
  let state: WatchState = fresh();
  let firstRun = false;
  try { state = { ...fresh(), ...JSON.parse(readFileSync(file, "utf8")) }; } catch { firstRun = true; }
  const save = () => {
    const temp = `${file}.${randomBytes(6).toString("hex")}`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  };
  if (firstRun) { try { save(); } catch { /* retried on the next change */ } }

  async function resolveDone(wait: Wait | undefined) {
    if (!wait?.signalId) return;
    const page = getPage(channel, wait.signalId);
    // A legacy watch entry may reference an ordinary page from a duplicate hit.
    if (!page?.crewWatch || page.state === "resolved") return;
    const result = resolvePage(channel, wait.signalId, "done");
    if (result.ok && result.changed) await broadcastPage(result.page);
  }

  function countVerdicts() {
    for (const wait of Object.values(state.waits)) {
      if (!wait.signalId || wait.counted) continue;
      const signal = readQueuedSignal(channel, wait.signalId) ??
        getOrCreateChannel(channel).signals.find((entry) => entry.id === wait.signalId);
      const decision = signal?.triage.decision;
      if (decision === "DROP") state.binned++;
      if (decision === "PASS") state.paged++;
      if (decision === "DROP" || decision === "PASS") wait.counted = true;
    }
  }

  /** One watch round over the owner's session list. */
  async function round(rawSlots: unknown[], origin?: string) {
    const now = Date.now();
    const slots = rawSlots.map(cleanSlot).filter((slot): slot is SlotView => slot !== null);
    const watched = slots.filter((slot) => isWatched(slot, state.ignored));
    state.watching = watched.length;
    state.lastRound = new Date(now).toISOString();
    const submitted: Array<{ key: string; state: WaitState; signalId?: string; duplicate?: boolean }> = [];
    if (!state.on) { countVerdicts(); save(); return { on: false, watching: state.watching, submitted }; }
    // A session missing from this list (closed, filtered, or a partial response)
    // keeps its wait and page: only a visible session whose state shows the wait
    // has ended resolves it.
    let budget = MAX_SUBMITS_PER_ROUND;
    const ordered = [...watched].sort((a, b) => (b.last_activity_ts ?? "").localeCompare(a.last_activity_ts ?? ""));
    for (const slot of ordered) {
      const waitState = classify(slot, now);
      const previous = state.waits[slot.key];
      const waitId = waitIdOf(slot);
      if (!waitState) {
        if (previous) { await resolveDone(previous); delete state.waits[slot.key]; }
        continue;
      }
      if (previous?.waitId === waitId) continue;
      if (previous) await resolveDone(previous);
      const recent = Date.parse(slot.last_activity_ts ?? slot.last_agent_ts ?? "");
      if (Number.isFinite(recent) && now - recent > RECENT_MS) {
        state.waits[slot.key] = { waitId, state: waitState, title: slot.title ?? slot.key, counted: true };
        continue;
      }
      if (budget-- <= 0) break;
      const result = await ingestSignal(channel, {
        source: CREW_SESSION_SOURCE,
        sender: CREW_SESSION_SENDER,
        content: crewWaitText[waitState],
        dedup_key: crewWatchKey(waitId),
        link: sessionLink(origin, slot.key),
      }, "crew-watch", false, eventText(slot, waitState));
      const body = result.body as { id?: string; duplicate?: boolean };
      if (result.status === 202 && typeof body.id === "string") {
        state.waits[slot.key] = { waitId, state: waitState, signalId: body.id, title: slot.title ?? slot.key };
        submitted.push({ key: slot.key, state: waitState, signalId: body.id, duplicate: body.duplicate });
      }
    }
    countVerdicts();
    save();
    return { on: true, watching: state.watching, submitted };
  }

  function status() {
    countVerdicts();
    const waiting = Object.entries(state.waits)
      .filter(([, wait]) => wait.signalId)
      .map(([key, wait]) => {
        const page = wait.signalId ? getPage(channel, wait.signalId) : undefined;
        const signal = wait.signalId ? readQueuedSignal(channel, wait.signalId) ??
          getOrCreateChannel(channel).signals.find((entry) => entry.id === wait.signalId) : undefined;
        return { key, title: wait.title, state: wait.state, signalId: wait.signalId,
          decision: signal?.triage.decision, reason: signal?.triage.reason, page: page?.state };
      });
    return { on: state.on, watching: state.watching, binned: state.binned, paged: state.paged,
      ignored: state.ignored, announced: state.announced, upgradedFrom021, lastRound: state.lastRound, sessions: waiting };
  }

  function control(action: string, value?: string) {
    if (action === "on") state.on = true;
    else if (action === "off") state.on = false;
    else if (action === "ignore" || action === "unignore") {
      const entry = (value ?? "").trim().slice(0, 120);
      if (!entry) throw new Error("Name the session (its title or a word from it).");
      state.ignored = state.ignored.filter((item) => item.toLowerCase() !== entry.toLowerCase());
      if (action === "ignore") state.ignored.push(entry);
      for (const [key, wait] of Object.entries(state.waits)) {
        if (action === "ignore" && (key === entry || wait.title.toLowerCase().includes(entry.toLowerCase()))) delete state.waits[key];
      }
    } else if (action === "announce") state.announced = true;
    else if (action !== "status") throw new Error("Unknown action.");
    save();
    return status();
  }

  // A late verdict pages only while its session is still on the same wait.
  setPageGate((signal) => !isCrewSession(signal) || signal.channelId !== channel ||
    Object.values(state.waits).some((wait) => wait.signalId === signal.id));

  return { round, status, control, pendingSessionPages: () => listPages(channel).filter((page) => page.state !== "resolved" &&
    Object.values(state.waits).some((wait) => wait.signalId === page.signalId)) };
}

export type CrewWatch = ReturnType<typeof createWatch>;

/** Owner routes (signed principal, from the sidebar and background window). */
export function mountCrewWatchOwner(app: Hono, watch: CrewWatch): void {
  app.post("/api/setup/watch/round", bodyLimit({ maxSize: 512_000 }), async (c) => {
    const body = await c.req.json().catch(() => null) as { slots?: unknown; origin?: unknown } | null;
    if (!Array.isArray(body?.slots) || body.slots.length > 500) {
      return c.json({ error: "bad_request", message: "`slots` must be the Crew session list." }, 400);
    }
    return c.json(await watch.round(body.slots, typeof body.origin === "string" ? body.origin : undefined));
  });
  app.get("/api/setup/watch", (c) => c.json(watch.status()));
}

/** Counts only, for the D1 standby line. Readers need only the channel id, as for pages. */
export function mountCrewWatchSummary(app: Hono, watch: CrewWatch, channel: string): void {
  app.get("/api/watch-summary/:channelId", (c) => {
    if (c.req.param("channelId") !== channel) return c.json({ on: false, watching: 0, binned: 0 });
    const { on, watching, binned } = watch.status();
    return c.json({ on, watching, binned });
  });
}

/** Dan's routes (connection token; mounted under the guarded /api/crew/*). */
export function mountCrewWatchAgent(app: Hono, watch: CrewWatch): void {
  app.post("/api/crew/watch-control/:channelId", bodyLimit({ maxSize: 4096 }), async (c) => {
    const body = await c.req.json().catch(() => null) as { action?: unknown; value?: unknown } | null;
    try {
      return c.json(watch.control(String(body?.action ?? "status"), typeof body?.value === "string" ? body.value : undefined));
    } catch (error) {
      return c.json({ error: "bad_request", message: error instanceof Error ? error.message : "Bad request." }, 400);
    }
  });
}
