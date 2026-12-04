import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getConnInfo } from "@hono/node-server/conninfo";
import { bodyLimit } from "hono/body-limit";
import type { Context, Hono } from "hono";
import { setAnalysisDeliveryGuard, findAnalysisReceipt } from "./analysis-queue.js";
import { checkOperatorAuth } from "./operator-auth.js";
import { findPageReceiptByDedupKey, getPage, listPages, resolvePage } from "./pages.js";
import { ingestSignal } from "./signal-ingest.js";
import { broadcastPage } from "./page-routes.js";
import { mountDutyCi } from "./duty-ci.js";

const labels = { kiro: "Kiro CLI", codex: "Codex CLI", claude: "Claude Code" } as const;
const categories = {
  decision: "The assistant explicitly requested a human decision before it can proceed.",
  incident: "The assistant reported a production outage, payment failure, or active security incident.",
  error: "The host reported a failed turn. A human decision or production impact is unconfirmed.",
} as const;
type Host = keyof typeof labels;
type Grant = { host: Host; channel: string; project: string; profile: string; events: string[]; secret?: string; disabled?: boolean };
type Observation = {
  session: string; kind: string; observedAt: number; turn?: string;
  category?: keyof typeof categories; correlation?: string; exact?: boolean; fallback?: string;
};
type Waiting = {
  key: string; ticket: string; observedAt: number; kind: "approval" | "candidate";
  correlation?: string; exact?: boolean; id?: string; resolved?: true; processedAt?: number; turn?: string; generation?: string;
  ambiguous?: true; project?: string;
};
type Session = {
  id: string; host: Host; project: string; grants: string[]; last: number;
  ended: boolean; prompt?: number; turn?: string; waiting: Waiting[];
};
type Journal = {
  sessions: Record<string, Session>; excluded: string[]; paused?: boolean; drill?: boolean;
};

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hex = /^[a-f0-9]{64}$/;
const grantPattern = /^[a-f0-9]{32}$/;
const digest = (input: string) => createHash("sha256").update(input).digest("hex");
const route = "/local/watch/:grant";

function validEvent(event: Observation, grant: Grant) {
  if (!event || typeof event.session !== "string" || !idPattern.test(event.session) ||
      typeof event.kind !== "string" || !Number.isSafeInteger(event.observedAt) ||
      Math.abs(Date.now() - event.observedAt) > 15_000 ||
      (event.turn !== undefined && (typeof event.turn !== "string" || !idPattern.test(event.turn)))) return false;
  const allowed = ["session", "kind", "observedAt", "turn"];
  const has = (...names: string[]) => names.some((name) => grant.events.includes(name));
  let enabled: boolean;
  switch (event.kind) {
    case "present": enabled = has("SessionStart"); break;
    case "ended": enabled = has("SessionEnd"); break;
    case "prompt": enabled = has("UserPromptSubmit", "PromptSubmit"); break;
    case "observed": enabled = has("Stop", "AgentStop"); break;
    case "candidate":
      allowed.push("category");
      enabled = typeof event.category === "string" && Object.hasOwn(categories, event.category) &&
        (event.category === "error" ? has("StopFailure") : has("Stop", "AgentStop"));
      break;
    case "approval":
      allowed.push("exact", "correlation");
      enabled = has("PermissionRequest") && typeof event.exact === "boolean" &&
        typeof event.correlation === "string" && hex.test(event.correlation);
      break;
    case "processed":
      allowed.push("correlation", "fallback");
      enabled = has("PostToolUse", "PostToolUseFailure") &&
        [event.correlation, event.fallback].some((value) => typeof value === "string" && hex.test(value)) &&
        [event.correlation, event.fallback].every((value) => value === undefined || (typeof value === "string" && hex.test(value)));
      break;
    default: return false;
  }
  return enabled && Object.keys(event).every((field) => allowed.includes(field));
}

/** CLI session hooks (Kiro, Codex, Claude Code). Runs in the CLI server and, since 0.2.2, in the Crew backend too,
 * so CLI hosts and Crew can share one server. In Crew the journal uses its own file next to the Crew watch's. */
export function mountSessionWatch(app: Hono, root: string, channel: string, nonce: string, port: number | (() => number),
  operator: string | null, file = "session-watch.json") {
  const portNow = () => (typeof port === "function" ? port() : port);
  const path = join(root, file);
  const observedThisBoot = new Set<string>();
  let journal: Journal = { sessions: {}, excluded: [] };
  try { journal = JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  function save(next: Journal) {
    const temp = path + ".tmp";
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    renameSync(temp, path);
    journal = next;
  }
  const local = (c: Context) => getConnInfo(c).remote.address === "127.0.0.1" &&
    c.req.header("host") === "127.0.0.1:" + portNow();
  const grantFor = (id: string): Grant | undefined => {
    if (!grantPattern.test(id)) return;
    try {
      const grant: Grant = JSON.parse(readFileSync(join(root, "watch-" + id + ".json"), "utf8"));
      if (grant.channel === channel && grant.secret && !grant.disabled && Object.hasOwn(labels, grant.host)) return grant;
    } catch { /* Unavailable or revoked. */ }
  };
  const ownOperator = (c: Context) => local(c) && checkOperatorAuth(c.req.header("authorization"), operator);
  mountDutyCi(app, root, channel, portNow, () => Boolean(journal.paused));
  const sessionList = (grantId?: string) => Object.entries(journal.sessions)
    .filter(([, state]) => !grantId || state.grants.includes(grantId))
    .sort(([, a], [, b]) => b.last - a.last)
    .map(([key, state]) => ({
      key, client: labels[state.host], session: state.id, project: state.project,
      state: state.ended ? "ended" : "observed", excluded: journal.excluded.includes(key),
      pending: state.waiting.filter((wait) => wait.id && getPage(channel, wait.id)?.state !== "resolved" && getPage(channel, wait.id)).length,
    }));
  function clearDrill() {
    const drill = listPages(channel).find((page) => page.source === "signal99-drill" && page.demonstration && page.state !== "resolved");
    if (!drill) return;
    const result = resolvePage(channel, drill.signalId, "logged");
    if (result.ok && result.changed) void broadcastPage(result.page);
  }
  function logWait(wait: Waiting) {
    const explicit = wait.kind === "approval";
    const id = wait.id ?? findPageReceiptByDedupKey(channel, wait.key, explicit)?.signalId ?? findAnalysisReceipt(channel, wait.key)?.id;
    if (!id) return;
    const result = resolvePage(channel, id, "logged");
    if (result.ok && result.changed) void broadcastPage(result.page);
  }
  setAnalysisDeliveryGuard((signal) => {
    if (signal.channelId !== channel) return true;
    if (signal.dedupKey?.startsWith("ci:")) return !journal.paused;
    if (!signal.dedupKey?.startsWith("watch:")) return true;
    const session = Object.entries(journal.sessions).find(([, state]) =>
      state.waiting.some((wait) => wait.key === signal.dedupKey));
    const wait = session?.[1].waiting.find((wait) => wait.key === signal.dedupKey);
    if (!wait || !session || wait.resolved || journal.paused || journal.excluded.includes(session[0]) ||
        !session[1].grants.some((id) => grantFor(id))) return false;
    if (signal.triage.decision === "PASS") clearDrill();
    return true;
  });

  app.get(route, (c) => {
    const id = c.req.param("grant");
    const grant = local(c) && grantFor(id);
    if (!grant || !checkOperatorAuth(c.req.header("authorization"), createHmac("sha256", grant.secret!).update(nonce).digest("hex"))) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const sessions = sessionList(id).filter((session) => session.state !== "ended" && !session.excluded);
    return c.json({ status: journal.paused ? "paused" : observedThisBoot.has(grant.secret!) && sessions.length ? "connected" : "waiting",
      sessions: sessions.slice(0, 20) });
  });

  // Serialize changes, including the first-run drill, across concurrent emitters.
  let pending = Promise.resolve();
  function serialized<T>(action: () => Promise<T> | T) {
    const operation = pending.then(action);
    pending = operation.then(() => undefined, () => undefined);
    return operation;
  }

  app.post(route, bodyLimit({ maxSize: 700 }), async (c) => {
    const grantId = c.req.param("grant");
    const body = await c.req.json<Observation>().catch(() => null);
    return serialized(async () => {
      const grant = local(c) && grantFor(grantId);
      if (!grant || !checkOperatorAuth(c.req.header("authorization"), createHmac("sha256", grant.secret!).update(nonce).digest("hex"))) {
        return c.json({ error: "unauthorized" }, 401);
      }
      if (!body || !validEvent(body, grant)) return c.json({ error: "invalid_event" }, 400);
      observedThisBoot.add(grant.secret!);
      const scope = digest([grant.host, grant.profile, body.session].join("\0"));
      const next = structuredClone(journal);
      const existing = next.sessions[scope];
      if (!existing && (body.kind === "ended" || body.kind === "processed")) return c.json({ accepted: false }, 202);
      if (!existing && Object.keys(next.sessions).length >= 512) return c.json({ error: "session_limit" }, 429);
      if (next.excluded.includes(scope)) return c.json({ accepted: false }, 202);
      const state = next.sessions[scope] ??= {
        host: grant.host, project: grant.project, id: body.session, grants: [],
        last: 0, ended: false, waiting: [],
      };
      // Aliases share one identity. Later receipts may add an alias but cannot replay a wait.
      if (!state.grants.includes(grantId)) state.grants.push(grantId);
      state.last = Math.max(state.last, body.observedAt);
      if (body.kind === "ended" || body.kind === "present") {
        if (body.observedAt === state.last) state.ended = body.kind === "ended";
      }
      if (body.kind === "prompt" && body.observedAt === state.last) state.ended = false;
      if (body.kind === "prompt" && body.observedAt > (state.prompt ?? 0) && (!body.turn || body.turn !== state.turn)) {
        state.prompt = body.observedAt;
        state.turn = body.turn;
      }
      // Prompt submission can be blocked by another native hook. A subsequent
      // event from the new turn establishes that the host accepted the reply.
      const progressed = ["observed", "approval", "processed"].includes(body.kind) ||
        (body.kind === "candidate" && body.category !== "error");
      if (progressed && state.prompt && body.observedAt >= state.prompt &&
          (!body.turn || body.turn === state.turn)) {
        for (const wait of state.waiting) {
          if (wait.kind === "candidate" && wait.observedAt < state.prompt) wait.resolved = true;
        }
      }
      if (body.kind === "processed") {
        const match = state.waiting.filter((wait) => wait.kind === "approval" && !wait.resolved &&
          wait.observedAt <= body.observedAt && (wait.exact ? wait.correlation === body.correlation :
            wait.correlation === body.fallback && wait.turn === (body.turn ?? state.turn)));
        if (match.length === 1 && !match[0]!.ambiguous) {
          match[0]!.resolved = true;
          match[0]!.processedAt = body.observedAt;
        }
      }
      if (body.turn && (body.kind === "observed" || (body.kind === "candidate" && body.category !== "error"))) {
        for (const wait of state.waiting) {
          if (wait.kind === "approval" && wait.turn === body.turn && body.observedAt > wait.observedAt) wait.resolved = true;
        }
      }
      if (body.kind !== "approval" && body.kind !== "candidate") {
        save(next);
        for (const wait of state.waiting) if (wait.resolved) logWait(wait);
        return c.json({ accepted: true }, 202);
      }
      if (next.paused || body.observedAt < (state.prompt ?? 0) || state.ended) return c.json({ accepted: false }, 202);

      const generation = body.kind === "approval" && body.exact ? "exact" : body.turn ?? state.turn ?? String(state.prompt ?? 0);
      const previous = body.kind === "approval" && !body.exact ? state.waiting.slice().reverse().find((record) =>
        record.kind === "approval" && record.correlation === body.correlation && record.generation === generation) : undefined;
      const replay = previous && (!previous.processedAt || body.observedAt <= previous.processedAt);
      const key = replay ? previous.key : "watch:" + digest([scope, body.kind, generation, body.correlation ?? "",
        previous?.processedAt ?? ""].join("\0"));
      let wait = state.waiting.find((record) => record.key === key);
      if (wait?.id || wait?.resolved) {
        if (!wait.resolved && body.kind === "approval" && !body.exact && body.observedAt !== wait.observedAt) {
          // The host didn't supply a request ID. Two identical tool calls in
          // one turn may look like retries. Wait for that turn to finish.
          wait.ambiguous = true;
        }
        save(next);
        for (const record of state.waiting) if (record.resolved) logWait(record);
        return c.json({ accepted: true, id: wait.id, duplicate: true }, 202);
      }
      if (!wait) {
        if (state.waiting.length >= 4096) return c.json({ error: "generation_limit" }, 429);
        wait = { key, ticket: randomBytes(16).toString("hex"), kind: body.kind, observedAt: body.observedAt,
          correlation: body.correlation, exact: body.exact, turn: body.turn ?? state.turn, generation, project: grant.project };
        state.waiting.push(wait);
      }
      // Persist the generation before delivery. A retry uses the same receipt key.
      save(next);
      for (const record of state.waiting) if (record.resolved) logWait(record);
      if (body.kind === "approval") clearDrill();
      const result = await ingestSignal(channel, {
        source: labels[grant.host], dedup_key: key,
        link: "http://127.0.0.1:" + portNow() + "/session-receipt/" + wait.ticket,
        content: body.kind === "approval" ? grant.host.toUpperCase() + " NEEDS APPROVAL" : categories[body.category!],
        urgency_hint: body.kind === "approval" ? "404" : undefined,
      }, body.kind === "approval" ? "approval" : "session");
      if (result.status !== 202) return c.json(result.body, result.status);
      const committed = structuredClone(journal);
      committed.sessions[scope]!.waiting.find((record) => record.key === key)!.id = result.body.id;
      save(committed);
      return c.json({ accepted: true, id: result.body.id, duplicate: Boolean(result.body.duplicate) }, 202);
    });
  });

  app.get("/session-receipt/:ticket", (c) => {
    if (!local(c) || !grantPattern.test(c.req.param("ticket"))) return c.text("Session receipt unavailable.", 404);
    const ticket = c.req.param("ticket");
    const state = Object.values(journal.sessions).find((session) => session.waiting.some((wait) => wait.ticket === ticket));
    const wait = state?.waiting.find((item) => item.ticket === ticket);
    if (!state || !wait) return c.text("Session receipt unavailable.", 404);
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.text(labels[state.host] + "\nSession " + state.id + "\nProject " + (wait.project ?? state.project) +
      "\nReturn to this session in your client. Direct focus is unavailable.");
  });

  app.get("/local/watch-control", (c) => {
    if (!ownOperator(c)) return c.json({ error: "unauthorized" }, 401);
    return c.json({ paused: Boolean(journal.paused), sessions: sessionList() });
  });
  app.post("/local/watch-control", bodyLimit({ maxSize: 512 }), async (c) => {
    if (!ownOperator(c)) return c.json({ error: "unauthorized" }, 401);
    const body = await c.req.json().catch(() => null);
    return serialized(async () => {
      const next = structuredClone(journal);
      if (body?.action === "pause" || body?.action === "resume") next.paused = body.action === "pause";
      else if (body?.action === "ignore" && typeof body.key === "string" && Object.hasOwn(next.sessions, body.key)) {
        if (!next.excluded.includes(body.key)) next.excluded.push(body.key);
      } else if (body?.action === "drill") {
        const ready = listPages(channel).some((page) => !page.demonstration && page.state !== "resolved");
        if (next.drill || ready || next.paused) return c.json({ drill: ready ? "pending_page" : "skipped" });
        const result = await ingestSignal(channel, {
          source: "signal99-drill", content: "DRILL ACK TO CLEAR", urgency_hint: "200", dedup_key: "demo:duty-first-run",
        }, "operator", true);
        if (result.status !== 202) return c.json(result.body, result.status);
        next.drill = true;
        save(next);
        return c.json({ drill: "sent" });
      } else return c.json({ error: "invalid_action" }, 400);
      save(next);
      return c.json({ paused: Boolean(next.paused) });
    });
  });
  return { paused: () => Boolean(journal.paused), clearDrill };
}
