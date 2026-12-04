// Public judge showcase route (/showcase). Serves the built SPA index.html
// without affecting /pager or the root / transmitter console.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { html } from "hono/html";
import { listPages } from "./pages.js";
import { channels } from "./store.js";

export function mountShowcaseRoute(app: Hono, webDist: string): void {
  const file = join(webDist, "index.html");
  const serveShowcase = (c: Context) => {
    if (!existsSync(file)) return c.json({ error: "showcase-not-built" }, 404);
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    return c.html(readFileSync(file, "utf8"));
  };
  app.get("/showcase", serveShowcase);
  app.get("/showcase/", serveShowcase);
  app.get("/showcase/receipt/:channelId/:signalId", (c) => {
    const { channelId, signalId } = c.req.param();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(channelId) || !/^sig_[a-z0-9]+_\d+$/.test(signalId)) return c.notFound();
    const page = listPages(channelId).find((p) => p.signalId === signalId && p.source === "showcase/sandbox");
    if (!page) return c.notFound();
    const signal = channels.get(channelId)?.signals.find((s) => s.id === signalId && s.source === page.source);
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    c.header("X-Content-Type-Options", "nosniff");
    return c.html(html`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Sandbox receipt · SIGNAL-99</title>
      <style>
        body{margin:0;background:#f6f6f3;color:#16191f;font:16px/1.5 system-ui,sans-serif;padding:clamp(16px,5vw,64px)}
        main{max-width:640px;margin:auto}h1{font-size:clamp(28px,6vw,44px);margin:.2em 0}
        small,dt{color:#535a65}dt{font-weight:650;margin-top:1em}dd{margin:0;overflow-wrap:anywhere}
        .input{white-space:pre-wrap;background:white;padding:1em;border:1px solid #deded8;border-radius:8px}
        .emergency{color:#a12424;font-weight:700}
      </style>
      <main><small>SIGNAL-99 / LIVE SANDBOX</small><h1>Sandbox receipt</h1>
      <p><strong class="${page.code === "911" ? "emergency" : ""}">${page.code} ${page.text}</strong></p>
      <dl><dt>Channel</dt><dd>${channelId}</dd><dt>Signal ID</dt><dd>${signalId}</dd>
      ${signal?.content ? html`<dt>Submitted input</dt><dd class="input">${signal.content}</dd>` : ""}
      ${signal?.triage ? html`<dt>Triage decision</dt><dd>${signal.triage.decision} · ${signal.triage.mode === "kiro" ? "KIRO" : "DIRECT"}</dd>` : ""}
      ${signal?.triage.reason ? html`<dt>Reason</dt><dd>${signal.triage.reason}</dd>` : ""}
      <dt>Page status</dt><dd>${{ ringing: "Ringing", acked: "Acknowledged · pending", resolved: "Resolved" }[page.state]}</dd>
      </dl></main></html>`);
  });
}
