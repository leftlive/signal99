import { crewChannelLabel } from "../../../crew-app/channel.mjs";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { html } from "hono/html";
import { CHANNEL_ID_RE } from "./evidence-route.js";
import { checkOperatorAuth } from "./operator-auth.js";
import { ingestSignal } from "./signal-ingest.js";
import { ackPage, getPage, listPages, resolvePage } from "./pages.js";
import { broadcastPage } from "./page-routes.js";
import { broadcast, getOrCreateChannel, saveRules } from "./store.js";
import { shiftPresetIndex, shiftPresets } from "./shift-presets.js";

const PRESET_CODES = ["DEEP", "RELEASE", "ON-CALL", "AFTER HOURS"] as const;

function presetCodeOf(directive?: string): string {
  const index = shiftPresetIndex(directive);
  return index >= 0 ? (PRESET_CODES[index] ?? "CUSTOM") : "CUSTOM";
}

function matchPresetDirective(raw: string): { directive: string; preset: string } | null {
  const norm = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["deep", "deepwork", "专注", "专注模式"].includes(norm)) {
    return { directive: shiftPresets[0]!.directive, preset: "DEEP" };
  }
  if (["release", "发布", "发布模式"].includes(norm)) {
    return { directive: shiftPresets[1]!.directive, preset: "RELEASE" };
  }
  if (["oncall", "值班", "值班模式"].includes(norm)) {
    return { directive: shiftPresets[2]!.directive, preset: "ON-CALL" };
  }
  if (["afterhours", "下班", "下班模式", "下班静默", "静默"].includes(norm)) {
    return { directive: shiftPresets[3]!.directive, preset: "AFTER HOURS" };
  }
  return null;
}

export function mountCrewDelivery(app: Hono, token: string, port: number): void {
  const route = "/api/crew/page/:channelId";
  app.use("/api/crew/*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    const direct = port === 0 ? /^127\.0\.0\.1:\d+$/.test(host) : host === `127.0.0.1:${port}`;
    if (!direct || !checkOperatorAuth(c.req.header("authorization"), token)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });

  app.get("/api/crew/handoff/:channelId", (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    const pages = listPages(channel).filter((page) => !page.demonstration);
    return c.json({
      awaitingAck: pages.filter((page) => page.state === "ringing").length,
      ackedPending: pages.filter((page) => page.state === "acked").length,
    });
  });

  app.get("/api/crew/rules/:channelId", (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    const ch = getOrCreateChannel(channel);
    const rules = { directive: ch.directive, active: ch.active };
    return c.json({
      channelId: channel,
      rules,
      preset: presetCodeOf(ch.directive),
      presets: shiftPresets.map((item, idx) => ({
        code: PRESET_CODES[idx] ?? item.label.toUpperCase(),
        label: item.label,
        directive: item.directive,
      })),
    });
  });

  app.post("/api/crew/rules/:channelId", bodyLimit({ maxSize: 16_384 }), async (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    let nextDirective: string | undefined;
    if (typeof b.preset === "string" && b.preset.trim()) {
      const matched = matchPresetDirective(b.preset);
      if (!matched) {
        return c.json({ error: "bad_request", message: "Unknown preset. Use DEEP, RELEASE, ON-CALL, or AFTER HOURS." }, 400);
      }
      nextDirective = matched.directive;
    } else if (typeof b.directive === "string" && b.directive.trim()) {
      const trimmed = b.directive.trim();
      if (trimmed.length > 2048) {
        return c.json({ error: "bad_request", message: "`directive` must be at most 2048 characters." }, 400);
      }
      const matched = matchPresetDirective(trimmed);
      nextDirective = matched ? matched.directive : trimmed;
    } else {
      return c.json({ error: "bad_request", message: "Provide `preset` or `directive`." }, 400);
    }
    if (typeof b.active !== "undefined" && typeof b.active !== "boolean") {
      return c.json({ error: "bad_request", message: "`active` must be a boolean." }, 400);
    }
    const ch = getOrCreateChannel(channel);
    const rules = { directive: nextDirective, active: typeof b.active === "boolean" ? b.active : true };
    saveRules(ch, rules);
    void broadcast(ch, { type: "rules", rules });
    return c.json({
      channelId: channel,
      rules,
      preset: presetCodeOf(rules.directive),
    });
  });

  app.get("/api/crew/signals/:channelId", (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    const rawLimit = Number(c.req.query("limit") ?? 20);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 20;
    const ch = getOrCreateChannel(channel);
    const allSignals = ch.signals.filter((signal) => !signal.demonstration).reverse();
    const pages = listPages(channel).filter((page) => !page.demonstration);
    const ringing = pages.filter((p) => p.state === "ringing");
    const acked = pages.filter((p) => p.state === "acked");
    const resolved = pages.filter((p) => p.state === "resolved");
    return c.json({
      channelId: channel,
      counts: {
        totalSignals: allSignals.length,
        passed: allSignals.filter((s) => s.triage.decision === "PASS").length,
        dropped: allSignals.filter((s) => s.triage.decision === "DROP").length,
        pendingTriage: allSignals.filter((s) => s.triage.decision === "PENDING").length,
        ringing: ringing.length,
        acked: acked.length,
        resolved: resolved.length,
      },
      signals: allSignals.slice(0, limit).map((s) => ({
        id: s.id,
        source: s.source,
        content: s.content,
        receivedAt: s.receivedAt,
        decision: s.triage.decision,
        urgency_code: s.triage.urgency_code,
        pager_text: s.triage.pager_text,
        reason: s.triage.reason,
        mode: s.triage.mode,
      })),
      pages: {
        ringing,
        acked,
        resolved: resolved.slice(0, 10),
      },
    });
  });

  app.post("/api/crew/triage/:channelId", bodyLimit({ maxSize: 16_384 }), async (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const content = typeof b.content === "string" ? b.content.trim() : "";
    if (!content || content.length > 4096) {
      return c.json({ error: "bad_request", message: "`content` (1–4096 chars) is required." }, 400);
    }
    const source = typeof b.source === "string" && b.source.trim() ? b.source.trim().slice(0, 128) : "dan-triage";
    const result = await ingestSignal(channel, {
      source,
      content,
      sender: "crew:submit_for_triage",
      urgency_hint: b.urgency_hint,
      dedup_key: b.dedup_key,
    }, "ordinary");
    return c.json(result.body, result.status);
  });

  app.post("/api/crew/pages/:channelId/:signalId/resolve", bodyLimit({ maxSize: 4096 }), async (c) => {
    const { channelId, signalId } = c.req.param();
    if (!CHANNEL_ID_RE.test(channelId)) return c.json({ error: "bad_channel" }, 400);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const rawAction = typeof b.action === "string" ? b.action.trim().toLowerCase() : "log";
    if (!["ack", "log", "logged", "done"].includes(rawAction)) {
      return c.json({ error: "bad_request", message: '`action` must be "ack", "log", or "done".' }, 400);
    }
    let targetId = signalId;
    if (signalId === "latest") {
      const pages = listPages(channelId);
      const target = pages.find((p) => p.state === "ringing") ?? pages.find((p) => p.state === "acked");
      if (!target) return c.json({ error: "not_found", message: "This channel has no pending pages." }, 404);
      targetId = target.signalId;
    } else if (!/^(sig|sim)_[a-z0-9]+_\d+$/.test(signalId)) {
      return c.json({ error: "bad_request", message: "Invalid signal_id." }, 400);
    }
    const result = rawAction === "ack"
      ? ackPage(channelId, targetId)
      : resolvePage(channelId, targetId, rawAction === "done" ? "done" : "logged");
    if (!result.ok) {
      return c.json({ error: result.status === 404 ? "not_found" : "bad_request", message: result.message }, result.status);
    }
    if (result.changed) await broadcastPage(result.page);
    return c.json({ channelId, page: result.page, changed: result.changed });
  });

  app.get("/crew/receipt/:channelId/:signalId", (c) => {
    const { channelId, signalId } = c.req.param();
    if (!CHANNEL_ID_RE.test(channelId) || !/^sig_[a-z0-9]+_\d+$/.test(signalId)) return c.notFound();
    const page = getPage(channelId, signalId);
    if (!page) return c.notFound();
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    c.header("X-Content-Type-Options", "nosniff");
    const state = { ringing: "Awaiting acknowledgment", acked: "Acknowledged · pending", resolved: "Resolved" };
    return c.html(html`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>Page receipt · SIGNAL-99</title>
      <style>body{max-width:36rem;margin:3rem auto;padding:0 1rem;background:#11141a;color:#e5e8ec;font:16px/1.5 system-ui}dt{color:#a8b4c3;margin-top:.75rem}dd{margin:0;overflow-wrap:anywhere}</style>
      <main><h1>Page receipt</h1><p>${page.code} ${page.text}</p>
      <dl><dt>Channel</dt><dd>${crewChannelLabel(channelId)}</dd><dt>Signal ID</dt><dd>${signalId}</dd>
      <dt>Received</dt><dd>${page.receivedAt}</dd><dt>Status</dt><dd>${state[page.state]}</dd></dl></main></html>`);
  });

  app.post(route, bodyLimit({ maxSize: 16_384 }), async (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    const result = await ingestSignal(channel, body, "crew");
    return c.json(result.body, result.status);
  });
}
