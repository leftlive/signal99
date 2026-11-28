// SIGNAL-99 server — Day 1 skeleton.
// Hono + TypeScript. Serves the API and (when built) the web static assets.
// No LLM, no keys, no deploy on Day 1. See .kiro/specs/01-triage-engine/.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  broadcast,
  channels,
  checkSimulatorRateLimit,
  getOrCreateChannel,
  startGcSweep,
  storeSignal,
  touchChannel,
  type SignalRecord,
} from "./store.js";
import { aiStatus, effectiveMode, getLlmApiKey, triage, applyHardSanitizer } from "./triage.js";
import { ingestSignal } from "./signal-ingest.js";
import { mountEvidence } from "./evidence-route.js";
import { configurePersistence, createPage, listPages, liveness } from "./pages.js";
import { mountPageRoutes } from "./page-routes.js";
import { mountPagerRoute } from "./pager-route.js";
import { loadOperatorToken } from "./operator-auth.js";

const VERSION = "0.1.0";
const PORT = Number(process.env.PORT ?? 8787);

/** Global run mode: "llm" when GEMINI_API_KEY is set, else "local-fallback". */
function getMode(): "llm" | "local-fallback" {
  return getLlmApiKey() ? "llm" : "local-fallback";
}

const startedAt = Date.now();
let signalCounter = 0;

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
  window.push(now);
  ipWindows.set(ip, window);
  return { allowed: true, retryAfterSec: 0 };
}

const app = new Hono();
app.use("/api/*", cors());

// ---------------------------------------------------------------- health
/** REQ-107: the same mode/ai pair /api/health returns, pushed on SSE so the badge stays current. */
function healthBrief(): { mode: "llm" | "local-fallback"; ai: ReturnType<typeof aiStatus> } {
  return { mode: effectiveMode(), ai: aiStatus() };
}

app.get("/api/health", (c) => {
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
      mode: getMode(),
      // Spec 05 REQ-92: page state + liveness restore the pager after refresh/reconnect.
      pages: listPages(channelId),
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
app.post("/api/signal/:channelId", async (c) => {
  const channelId = c.req.param("channelId");
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "127.0.0.1";
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return c.json({ error: "rate_limited", retryAfterSec: rl.retryAfterSec }, 429);
  }
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json", message: "Body must be valid JSON." }, 400);
  }
  // Validation, dedup (spec 04 REQ-77), triage, store, broadcast.
  const result = await ingestSignal(channelId, body);
  return c.json(result.body, result.status);
});

// ---------------------------------------------------------------- pages, presence, worker events (spec 05)
configurePersistence(process.env.SIGNAL99_STATE_FILE);
if (process.env.SIGNAL99_STATE_FILE) console.log(`[pages] persisting page state to ${process.env.SIGNAL99_STATE_FILE}`);
// REQ-98a: operator-only writes (presence, worker events) need this token; readers do not.
const opTok = loadOperatorToken();
const operatorToken = opTok.token;
if (!operatorToken) console.log(`[pages] operator writes disabled: ${opTok.reason}`);
mountPageRoutes(app, operatorToken);

// ---------------------------------------------------------------- rules (shift directive)
app.get("/api/rules/:channelId", (c) => {
  const channelId = c.req.param("channelId");
  const ch = getOrCreateChannel(channelId);
  return c.json({
    channelId,
    rules: { directive: ch.directive, active: ch.active },
  });
});

app.post("/api/rules/:channelId", async (c) => {
  const channelId = c.req.param("channelId");
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json", message: "Body must be valid JSON." }, 400);
  }
  const b = body as Record<string, unknown>;
  if (typeof b.directive !== "string" || b.directive.trim() === "") {
    return c.json({ error: "bad_request", message: "`directive` (string) is required." }, 400);
  }
  if (typeof b.active !== "undefined" && typeof b.active !== "boolean") {
    return c.json({ error: "bad_request", message: "`active` must be a boolean." }, 400);
  }

  const ch = getOrCreateChannel(channelId);
  ch.directive = b.directive;
  if (typeof b.active === "boolean") ch.active = b.active;
  touchChannel(ch);
  return c.json({
    channelId,
    rules: { directive: ch.directive, active: ch.active },
  });
});

// ---------------------------------------------------------------- chaos simulator
app.post("/api/simulate/:channelId", async (c) => {
  const channelId = c.req.param("channelId");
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

      // Create a fake signal (mix of PASS and DROP to exercise the full pipeline)
      signalCounter += 1;
      const sigId = `sim_${Date.now().toString(36)}_${signalCounter}`;
      const sources = ["simulator", "simulator"];
      const source = sources[Math.floor(Math.random() * sources.length)]!;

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

      // Triage with the real pipeline
      const t0 = Date.now();
      const outcome = await triage(ch.directive, content);
      const sanitized = applyHardSanitizer(outcome);
      console.log(
        `[simulator] ${sigId} ${sanitized.decision} ${sanitized.urgency_code} ${Date.now() - t0}ms`,
      );

      const signal: SignalRecord = {
        id: sigId,
        channelId,
        source,
        sender: "simulator",
        content,
        receivedAt: new Date().toISOString(),
        triage: sanitized,
      };

      storeSignal(ch, signal);
      const page = createPage(signal);
      await broadcast(ch, { type: "signal", signal, mode: sanitized.mode, health: healthBrief(), ...(page ? { page } : {}) });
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
const webDist = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "web", "dist");
if (existsSync(webDist)) {
  mountPagerRoute(app, webDist); // item #23: shared receiver, before static
  app.use("/*", serveStatic({ root: webDist }));
  console.log(`[static] serving ${webDist}`);
} else {
  app.get("/", (c) =>
    c.json({
      service: "signal99-server",
      version: VERSION,
      mode: getMode(),
      note: "API only. Build apps/web to serve the console.",
    }),
  );
}

// ---------------------------------------------------------------- boot
startGcSweep();
// Network exposure: loopback by default. Set HOST=0.0.0.0 only behind a
// trusted proxy / for the container deploy (architecture-guards).
const HOST = process.env.HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`[signal99] server listening on http://${HOST}:${info.port} (mode=${getMode()})`);
});
