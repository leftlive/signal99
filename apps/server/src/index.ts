// SIGNAL-99 server — Day 1 skeleton.
// Hono + TypeScript. Serves the API and (when built) the web static assets.
// No LLM, no keys, no deploy on Day 1. See .kiro/specs/01-triage-engine/.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  broadcast,
  channels,
  getOrCreateChannel,
  startGcSweep,
  storeSignal,
  touchChannel,
  type SignalRecord,
} from "./store.js";
import { getLlmApiKey, triage, applyHardSanitizer, type TriageOutcome } from "./triage.js";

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
app.get("/api/health", (c) => {
  const mode = getMode();
  return c.json({
    status: "ok",
    mode,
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
    });

    // heartbeat every 15 s so proxies don't close idle streams
    const timer = setInterval(() => {
      send({ type: "heartbeat", at: new Date().toISOString() }).catch(() => {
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
  const b = body as Record<string, unknown>;
  if (typeof b.source !== "string" || b.source.trim() === "") {
    return c.json({ error: "bad_request", message: "`source` (string) is required." }, 400);
  }
  if (typeof b.content !== "string" || b.content.trim() === "") {
    return c.json({ error: "bad_request", message: "`content` (string) is required." }, 400);
  }
  if (typeof b.sender !== "undefined" && typeof b.sender !== "string") {
    return c.json({ error: "bad_request", message: "`sender` must be a string." }, 400);
  }

  const ch = getOrCreateChannel(channelId);
  signalCounter += 1;
  const sigId = `sig_${Date.now().toString(36)}_${signalCounter}`;

  // Real triage pipeline: LLM → Zod validate → hard sanitizer (REQ-06, REQ-08, REQ-11)
  const t0 = Date.now();
  let outcome: TriageOutcome = await triage(ch.directive, b.content as string);
  outcome = applyHardSanitizer(outcome);
  // REQ-21: log id + decision + timing only, never full content
  console.log(`[triage] ${sigId} ${outcome.decision} ${outcome.urgency_code} mode=${outcome.mode} ${Date.now()-t0}ms`);

  const signal: SignalRecord = {
    id: sigId,
    channelId,
    source: b.source as string,
    sender: (b.sender as string | undefined) ?? null,
    content: b.content as string,
    receivedAt: new Date().toISOString(),
    triage: outcome,
  };
  storeSignal(ch, signal);
  await broadcast(ch, { type: "signal", signal, mode: outcome.mode });
  return c.json({ id: signal.id, channelId, queued: true }, 202);
});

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

// ---------------------------------------------------------------- static frontend (Day 7 deploy path)
const webDist = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "web", "dist");
if (existsSync(webDist)) {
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
serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`[signal99] server listening on http://localhost:${info.port} (mode=${getMode()})`);
});
