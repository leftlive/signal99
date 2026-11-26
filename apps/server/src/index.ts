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
  DEFAULT_DIRECTIVE,
  getOrCreateChannel,
  startGcSweep,
  storeSignal,
  touchChannel,
  type SignalRecord,
} from "./store.js";

const VERSION = "0.1.0";
const PORT = Number(process.env.PORT ?? 8787);
// Day 1: no LLM key is configured, so the run mode is local-fallback by definition.
const MODE = "local-fallback" as const;

const startedAt = Date.now();
let signalCounter = 0;

const app = new Hono();
app.use("/api/*", cors());

// ---------------------------------------------------------------- health
app.get("/api/health", (c) => {
  return c.json({
    status: "ok",
    mode: MODE,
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
      mode: MODE,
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
  const signal: SignalRecord = {
    id: `sig_${Date.now().toString(36)}_${signalCounter}`,
    channelId,
    source: b.source,
    sender: (b.sender as string | undefined) ?? null,
    content: b.content,
    receivedAt: new Date().toISOString(),
    // Day 1 stub: raw broadcast, no LLM triage yet. Day 2–3 replaces this
    // with the real pipeline (LLM → validate → sanitize → broadcast).
    triage: {
      decision: "PASS",
      urgency_code: "001",
      pager_text: (b.content as string).slice(0, 40),
      reason: "Day 1 stub: no LLM wired yet.",
      triage: "pending-stub",
    },
  };
  storeSignal(ch, signal);
  await broadcast(ch, { type: "signal", signal, mode: MODE });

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
      mode: MODE,
      note: "Day 1 skeleton: API only. Build apps/web to serve the console.",
    }),
  );
}

// ---------------------------------------------------------------- boot
startGcSweep();
serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`[signal99] server listening on http://localhost:${info.port} (mode=${MODE})`);
});
