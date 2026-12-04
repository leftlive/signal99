#!/usr/bin/env node
/**
 * Tiny mock of SIGNAL-99 GET /api/stream/:channelId for the Mac pager spike.
 * Default port 8788 — this machine's 8787 is already taken by another process.
 *
 * Events match the live server: init, then one PASS signal, plus heartbeats.
 * POST /api/page emits another signal to already-connected clients.
 */
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8788);
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS ?? 15_000);
const AUTO_PAGE = process.env.AUTO_PAGE !== "0";
const clients = new Set();

function sendSSE(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function pageEvent(channelId = "demo", o = {}) {
  return {
    type: "signal",
    signal: {
      id: `sig_spike_${Date.now()}`,
      channelId,
      source: "mock",
      sender: "mac-pager-spike",
      content: "Mac pager tech spike one ring",
      ...(o.link ? { link: o.link } : {}),
      receivedAt: new Date().toISOString(),
      triage: {
        decision: "PASS",
        urgency_code: o.code ?? "001",
        pager_text: o.text ?? "SPIKE PAGE - ONE RING",
        reason: "Mac pager tech spike",
        mode: "explicit",
      },
    },
    mode: "explicit",
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
    });
    res.end();
    return;
  }

  if (url.pathname === "/api/health") {
    res.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
    });
    res.end(
      JSON.stringify({
        status: "ok",
        mock: true,
        version: "mac-pager-spike",
        clients: clients.size,
      }),
    );
    return;
  }

  const stream = url.pathname.match(/^\/api\/stream\/([^/]+)$/);
  if (stream && req.method === "GET") {
    const channelId = decodeURIComponent(stream[1]);
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "access-control-allow-origin": "*",
    });
    sendSSE(res, "init", {
      type: "init",
      channelId,
      rules: { directive: "spike mock", active: true },
      signals: [],
      mode: "explicit",
    });
    clients.add(res);
    const pageTimer = setTimeout(() => {
      if (AUTO_PAGE && !res.writableEnded) sendSSE(res, "signal", pageEvent(channelId));
    }, 1500);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        sendSSE(res, "heartbeat", { type: "heartbeat", at: new Date().toISOString() });
      }
    }, HEARTBEAT_MS);
    req.on("close", () => {
      clearTimeout(pageTimer);
      clearInterval(heartbeat);
      clients.delete(res);
    });
    return;
  }

  if (url.pathname === "/api/page" && req.method === "POST") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      let o = {};
      try { o = JSON.parse(body || "{}"); } catch {}
      const event = pageEvent(o.channel ?? "demo", o);
      for (const client of clients) {
        sendSSE(client, "signal", event);
      }
      res.writeHead(202, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      });
      res.end(JSON.stringify({ queued: true, clients: clients.size, id: event.signal.id }));
    });
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not_found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[mock-sse] http://127.0.0.1:${PORT}/api/stream/demo`);
  console.log(`[mock-sse] trigger extra page: curl -X POST http://127.0.0.1:${PORT}/api/page -d '{"code":"911","text":"PROD DOWN","link":"http://127.0.0.1:${PORT}/evidence/demo/d1/"}'`);
});
