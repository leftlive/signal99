// SIGNAL-99 Exchange API and built web assets.

import { randomBytes } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  broadcast,
  channels,
  checkSimulatorRateLimit,
  getOrCreateChannel,
  startGcSweep,
  configureRules,
  saveRules,
} from "./store.js";
import { aiStatus, effectiveMode, isTriageClient, loadTriageBinding, observeTriageClient, selectTriageClient, verifyTriageClient } from "./triage.js";
import { ingestSignal } from "./signal-ingest.js";
import { mountEvidence } from "./evidence-route.js";
import { configurePersistence, getPage, listPages, liveness, soundMuted } from "./pages.js";
import { mountPageRoutes } from "./page-routes.js";
import { mountPagerRoute } from "./pager-route.js";
import { mountShowcaseRoute } from "./showcase-route.js";
import { checkOperatorAuth, loadOperatorToken } from "./operator-auth.js";
import { mountApprovalHooks } from "./approval-hooks.js";
import { mountSessionWatch } from "./session-watch.js";

import { configureQueue, readQueuedSignal, recoverAnalysis, retryJob } from "./analysis-queue.js";
import { mountCrewDan } from "./crew-dan.js";
import { mountCrewDelivery } from "./crew-delivery.js";
import { mountCrewSetup, publishCrewApprovalConnection } from "./crew-setup.js";
import { crewDataDirectory, publishCrewConnection } from "../../../crew-app/runtime.mjs";
import { CHANNEL_ID_RE } from "./evidence-route.js";
import { DAN_CREW_CHANNEL } from "../../../crew-app/channel.mjs";
import { SIGNAL99_VERSION } from "../../../crew-app/version.mjs";
import { mountCrewUpdate, mountCrewUpdateSetup } from "./crew-update.js";
import { legacyWatchKeys } from "./crew-session-signal.js";

const VERSION = SIGNAL99_VERSION;
const PORT = Number(process.env.PORT ?? 8787);
let boundPort = PORT;
const crew = process.env.SIGNAL99_CREW_APP === "1"
  ? { token: randomBytes(32).toString("base64url"), approvalNonce: randomBytes(32).toString("hex"), data: crewDataDirectory() }
  : null;
const HOST = crew ? "127.0.0.1" : process.env.HOST ?? "127.0.0.1";
const startedAt = Date.now();

// ---- Per-IP rate limiter (REQ-18): 30 signals/minute sliding window --------
const ipWindows = new Map<string, number[]>();
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

function checkRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const window = (ipWindows.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (window.length >= RATE_LIMIT) {
    const oldest = window[0]!;
    const retryAfterSec = Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000);
    return { allowed: false, retryAfterSec };
  }
  if (!ipWindows.has(ip) && ipWindows.size >= 4096) return { allowed: false, retryAfterSec: 60 };
  window.push(now);
  ipWindows.set(ip, window);
  return { allowed: true, retryAfterSec: 0 };
}

const app = new Hono();
const { SIGNAL99_APPROVAL_ROOT, SIGNAL99_APPROVAL_NONCE, SIGNAL99_CHANNEL } = process.env;
let sessionWatch: ReturnType<typeof mountSessionWatch> | undefined;
if (!crew && HOST === "127.0.0.1" && SIGNAL99_APPROVAL_ROOT && SIGNAL99_APPROVAL_NONCE && SIGNAL99_CHANNEL) {
  mountApprovalHooks(app, SIGNAL99_APPROVAL_ROOT, SIGNAL99_CHANNEL, SIGNAL99_APPROVAL_NONCE, PORT, {
    paused: () => sessionWatch?.paused() ?? false,
    approval: () => sessionWatch?.clearDrill(),
  });
}
if (crew) {
  app.use("*", async (c, next) => {
    if (!/^(127\.0\.0\.1|signal99\.apps\.localhost)(:\d+)?$/.test(c.req.header("host") ?? "")) {
      return c.json({ error: "invalid_host" }, 403);
    }
    await next();
  });
  // Before the delivery routes: after an in-place update, an agent still running the old tools is told to restart.
  const crewUpdate = mountCrewUpdate(app, crew.data, SIGNAL99_VERSION, crew.token);
  mountCrewDelivery(app, crew.token, PORT);
  mountCrewDan(app, () => boundPort);
  mountApprovalHooks(app, crew.data, DAN_CREW_CHANNEL, crew.approvalNonce, () => boundPort, {
    paused: () => sessionWatch?.paused() ?? false,
    approval: () => sessionWatch?.clearDrill(),
  });
  mountCrewSetup(app, {
    dataDir: crew.data,
    token: crew.token,
    approvalNonce: crew.approvalNonce,
    upgradedFrom021: crewUpdate.status().previous === "0.2.1",
    getPort: () => boundPort,
    healthBrief: () => healthBrief(),
  });
  mountCrewUpdateSetup(app, crewUpdate);
} else {
  app.use("/api/*", cors());
}
const limitBody = bodyLimit({ maxSize: 24_576 });
for (const path of ["/api/signal/*", "/api/operator/page/*", "/api/rules/*"]) app.use(path, limitBody);

// ---------------------------------------------------------------- health
/** REQ-107: the same mode/ai pair /api/health returns, pushed on SSE so the badge stays current. */
function healthBrief(): { mode: ReturnType<typeof effectiveMode>; ai: ReturnType<typeof aiStatus> } {
  return { mode: effectiveMode(), ai: aiStatus() };
}

app.get("/api/health", (c) => {
  observeTriageClient();
  const mode = effectiveMode();
  return c.json({
    status: "ok",
    mode,
    ai: aiStatus(),
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    channels: channels.size,
    version: VERSION,
  });
});

// ---------------------------------------------------------------- SSE stream
app.get("/api/stream/:channelId", (c) => {
  const channelId = c.req.param("channelId");
  if (!CHANNEL_ID_RE.test(channelId)) return c.json({ error: "bad_channel" }, 400);
  const ch = getOrCreateChannel(channelId);

  return streamSSE(c, async (stream) => {
    const send = async (event: Record<string, unknown>) => {
      await stream.writeSSE({
        data: JSON.stringify(event),
        event: (event.type as string) ?? "message",
      });
    };
    ch.clients.add(send);

    // init: current rules + recent snapshot
    await send({
      type: "init",
      channelId,
      rules: { directive: ch.directive, active: ch.active },
      signals: ch.signals,
      mode: effectiveMode(),
      // Spec 05 REQ-92: page state + liveness restore the pager after refresh/reconnect.
      pages: listPages(channelId),
      muted: soundMuted(channelId),
      liveness: liveness(channelId),
      health: healthBrief(),
    });

    // heartbeat every 15 s so proxies don't close idle streams
    const timer = setInterval(() => {
      send({ type: "heartbeat", at: new Date().toISOString(), liveness: liveness(channelId), health: healthBrief() }).catch(() => {
        /* client gone; abort handler cleans up */
      });
    }, 15_000);

    // Hold the stream open until the client disconnects.
    await new Promise<void>((resolve) => {
      stream.onAbort(() => {
        clearInterval(timer);
        ch.clients.delete(send);
        resolve();
      });
    });
  });
});

// ---------------------------------------------------------------- signal ingest
// Separate authenticated delivery from the advisory hints of ordinary ingress.
app.post("/api/signal/:channelId", (c) => acceptSignal(c, false));
app.post("/api/operator/page/:channelId", (c) => acceptSignal(c, true));

async function acceptSignal(c: Context, operatorPage: boolean) {
  const { channelId } = c.req.param();
  if (operatorPage && !checkOperatorAuth(c.req.header("authorization"), operatorToken)) {
    return c.json({ error: "unauthorized", message: "operator token required" }, 401);
  }
  if (!CHANNEL_ID_RE.test(channelId)) return c.json({ error: "bad_channel" }, 400);
  const ip = getConnInfo(c).remote.address ?? "unknown";
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return c.json({ error: "rate_limited", retryAfterSec: rl.retryAfterSec }, 429);
  }
  if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json")) {
    return c.json({ error: "expected_json" }, 415);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json", message: "Body must be valid JSON." }, 400);
  }
  // Validation, dedup (spec 04 REQ-77), triage, store, broadcast.
  const demonstration = operatorPage && (body as { demonstration?: unknown } | null)?.demonstration === true;
  const result = await ingestSignal(channelId, body, operatorPage ? "operator" : "ordinary", demonstration);
  return c.json(result.body, result.status);
}

// ---------------------------------------------------------------- pages, presence, worker events (spec 05)
const stateFile = crew ? join(crew.data, "pages.json")
  : resolve(process.env.SIGNAL99_STATE_FILE ?? ".signal99/pages.json");
mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
configureRules(stateFile + ".rules");
loadTriageBinding(stateFile + ".triage");
const legacyKeys = crew ? legacyWatchKeys(crew.data) : new Map<string, string>();
const legacyKey = (channelId: string, signalId: string) =>
  channelId === DAN_CREW_CHANNEL ? legacyKeys.get(signalId) : undefined;
configureQueue(stateFile + ".analysis", legacyKey);
// Old watch rounds journaled duplicate IDs too. Only a confirmed analysis
// record can supply provenance that was missing from the saved page.
configurePersistence(stateFile, (page) => readQueuedSignal(page.channelId, page.signalId)?.crewWatch === true);
observeTriageClient();
setInterval(() => {
  observeTriageClient();
  void recoverAnalysis().catch(() => console.error("[triage] could not recover pending analysis"));
}, 10_000).unref();
app.get("/api/signals/:channelId/:id", (c) => {
  const { channelId, id } = c.req.param();
  const signal = readQueuedSignal(channelId, id) ?? channels.get(channelId)?.signals.find((item) => item.id === id);
  const page = getPage(channelId, id);
  if (!signal && !page) return c.json({ error: "unknown_signal" }, 404);
  return c.json({ id, triage: signal?.triage, page: page ?? null });
});
app.post("/api/analysis/:channelId/:id/retry", (c) => {
  const { channelId, id } = c.req.param();
  return retryJob(channelId, id) ? c.json({ queued: true }, 202) : c.json({ error: "not_pending" }, 404);
});
// REQ-98a: operator-only writes (presence, worker events) need this token; readers do not.
const opTok = crew ? { token: null, reason: "Crew duty integration is disabled" } : loadOperatorToken();
const operatorToken = opTok.token;
if (!crew && HOST === "127.0.0.1" && SIGNAL99_APPROVAL_ROOT && SIGNAL99_APPROVAL_NONCE && SIGNAL99_CHANNEL) {
  sessionWatch = mountSessionWatch(app, SIGNAL99_APPROVAL_ROOT, SIGNAL99_CHANNEL, SIGNAL99_APPROVAL_NONCE, PORT, operatorToken);
} else if (crew) {
  // CLI hosts on this machine can join the Crew server (start.mjs --crew <data> watch install <host>).
  // The connection token guards the watch controls; the journal sits next to the Crew watch's file.
  sessionWatch = mountSessionWatch(app, crew.data, DAN_CREW_CHANNEL, crew.approvalNonce, () => boundPort, crew.token, "cli-session-watch.json");
}
if (!operatorToken) console.log(`[pages] operator writes disabled: ${opTok.reason}`);
mountPageRoutes(app, operatorToken);
if (HOST === "127.0.0.1") {
  const connectionToken = crew?.token ?? operatorToken;
  const localOnly = (c: Context) => getConnInfo(c).remote.address === "127.0.0.1" &&
    /^127\.0\.0\.1:\d+$/.test(c.req.header("host") ?? "") &&
    checkOperatorAuth(c.req.header("authorization"), connectionToken);
  const verify = async (c: Context) => {
    if (!localOnly(c)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await verifyTriageClient();
    return c.json(healthBrief());
  };
  app.post("/local/kiro/verify", verify);
  app.post("/local/triage/verify", verify);
  app.post("/local/triage/client", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!localOnly(c)) return c.json({ error: "unauthorized" }, 401);
    const body = await c.req.json().catch(() => null);
    if (!isTriageClient(body?.client)) return c.json({ error: "invalid_client" }, 400);
    selectTriageClient(body.client);
    const health = healthBrief();
    for (const channel of channels.values()) void broadcast(channel, { type: "health", health });
    return c.json(health);
  });
}

// ---------------------------------------------------------------- rules (shift directive)
app.get("/api/rules/:channelId", (c) => {
  const channelId = c.req.param("channelId");
  if (!CHANNEL_ID_RE.test(channelId)) return c.json({ error: "bad_channel" }, 400);
  const ch = getOrCreateChannel(channelId);
  return c.json({
    channelId,
    rules: { directive: ch.directive, active: ch.active },
  });
});

app.post("/api/rules/:channelId", async (c) => {
  const channelId = c.req.param("channelId");
  if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json")) {
    return c.json({ error: "expected_json" }, 415);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json", message: "Body must be valid JSON." }, 400);
  }
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.directive !== "string" || b.directive.trim() === "" || b.directive.length > 2048) {
    return c.json({ error: "bad_request", message: "`directive` (string) is required." }, 400);
  }
  if (typeof b.active !== "undefined" && typeof b.active !== "boolean") {
    return c.json({ error: "bad_request", message: "`active` must be a boolean." }, 400);
  }

  if (!CHANNEL_ID_RE.test(channelId)) return c.json({ error: "bad_channel" }, 400);
  const ch = getOrCreateChannel(channelId);
  if (b.previous !== undefined) {
    const previous = b.previous as { directive?: unknown; active?: unknown } | null;
    if (previous?.directive !== ch.directive || previous.active !== ch.active) {
      return c.json({ error: "shift_changed", rules: { directive: ch.directive, active: ch.active } }, 409);
    }
  }
  const rules = { directive: b.directive, active: typeof b.active === "boolean" ? b.active : ch.active };
  saveRules(ch, rules);
  void broadcast(ch, { type: "rules", rules });
  return c.json({ channelId, rules });
});

// ---------------------------------------------------------------- chaos simulator
app.post("/api/simulate/:channelId", async (c) => {
  const channelId = c.req.param("channelId");
  if (!CHANNEL_ID_RE.test(channelId)) return c.json({ error: "bad_channel" }, 400);
  const ch = getOrCreateChannel(channelId);

  // Check simulator rate limit: 2 runs/min per channel
  const rl = checkSimulatorRateLimit(ch);
  if (!rl.allowed) {
    return c.json({ error: "rate_limited", retryAfterSec: rl.retryAfterSec }, 429);
  }

  // Queue 15–20 random signals over 18 seconds
  const signalCount = Math.floor(Math.random() * 6) + 15; // 15–20
  const delayBetweenSignals = (18_000 / signalCount) | 0; // ms between signals

  // Start the simulator run asynchronously (don't block the response)
  (async () => {
    for (let i = 0; i < signalCount; i++) {
      // Delay by a random amount around the target interval
      const jitter = (Math.random() - 0.5) * (delayBetweenSignals * 0.3);
      const delay = Math.max(10, delayBetweenSignals + jitter);
      await new Promise((resolve) => setTimeout(resolve, delay));

      // Some messages that may triage to PASS or DROP
      const prompts = [
        "Production database connection timeout on payment service",
        "Build pipeline succeeded — deployed to staging",
        "New Slack message in #general: hello everyone",
        "Stripe webhook: 500 error on subscription update",
        "Morning standup reminder — please update your status",
        "Security scan detected 0 vulnerabilities",
        "API rate limit exceeded for user 123",
        "Team standup tomorrow at 2 PM",
        "Deployment to production completed",
        "Coffee machine is broken again",
      ];
      const content = prompts[Math.floor(Math.random() * prompts.length)]!;

      await ingestSignal(channelId, { source: "simulator", content });
    }
  })().catch((err) => {
    console.error(`[simulator] run failed for ${channelId}:`, err);
  });

  return c.json({ id: `sim_${Date.now()}`, channelId, queued: true }, 202);
});

// ---------------------------------------------------------------- duty evidence (spec 04, REQ-76, REQ-82)
// Off unless SIGNAL99_EVIDENCE_DIR is set. Read-only files written by the
// signal99-duty CLI, served only under the duty's own channel
// (/evidence/:channelId/:dutyId/). See evidence-route.ts.
const evidenceDir = process.env.SIGNAL99_EVIDENCE_DIR;
if (evidenceDir) {
  mountEvidence(app, resolve(evidenceDir));
  console.log(`[evidence] serving ${resolve(evidenceDir)} at /evidence/:channelId/:dutyId/`);
}

// ---------------------------------------------------------------- static frontend (Day 7 deploy path)
const webDist = (crew && process.env.SIGNAL99_WEB_DIST) || join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "web", "dist");
if (existsSync(webDist)) {
  mountPagerRoute(app, webDist); // item #23: shared receiver, before static
  mountShowcaseRoute(app, webDist); // public judge showcase SPA fallback
  if (crew) app.use("/api/desktop/files/*", serveStatic({
    root: webDist,
    rewriteRequestPath: (path) => path.replace(/^\/api\/desktop\/files/, ""),
  }));
  app.use("/*", serveStatic({ root: webDist }));
  console.log(`[static] serving ${webDist}`);
} else {
  app.get("/", (c) =>
    c.json({
      service: "signal99-server",
      version: VERSION,
      mode: effectiveMode(),
      note: "API only. Build apps/web to serve the console.",
    }),
  );
}

// ---------------------------------------------------------------- boot
startGcSweep();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(0));
setInterval(() => {
  for (const [ip, times] of ipWindows) if (times.at(-1)! < Date.now() - RATE_WINDOW_MS) ipWindows.delete(ip);
}, RATE_WINDOW_MS).unref();
// Network exposure: loopback by default. Set HOST=0.0.0.0 only behind a
// trusted proxy / for the container deploy (architecture-guards).
serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  boundPort = info.port;
  if (crew) {
    publishCrewConnection(crew.data, info.port, crew.token);
    publishCrewApprovalConnection(crew.data, info.port, crew.approvalNonce);
  }
  console.log(`[signal99] server listening on http://${HOST}:${info.port} (mode=${effectiveMode()})`);
});
