// Page, presence and worker-event API (spec 05, REQ-91–98). JSON in/out.
// Mounted by index.ts; tested directly with app.request().

import type { Hono } from "hono";
import {
  ackPage,
  claimRing,
  finishRing,
  reserveRing,
  soundMuted,
  setSoundMuted,
  getPage,
  INSTANCE_RE,
  listPages,
  liveness,
  recordWorkerEvent,
  resolvePage,
  touchPresence,
  type PageRecord,
} from "./pages.js";
import { broadcast, getOrCreateChannel } from "./store.js";
import { checkOperatorAuth } from "./operator-auth.js";
import type { Context } from "hono";

const CHANNEL_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SIGNAL_RE = /^(sig|sim)_[a-z0-9]+_\d+$/;
const AGENT_RE = /^[A-Za-z0-9._-]{1,64}$/;
const DUTY_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;

export async function broadcastPage(page: PageRecord): Promise<void> {
  await broadcast(getOrCreateChannel(page.channelId), { type: "page", page: { ...page }, liveness: liveness(page.channelId) });
}

async function body(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    const b = await c.req.json();
    return typeof b === "object" && b !== null ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Spec 05 REQ-98a: presence and worker events are operator-only writes.
 * `operatorToken` null means operator writes are disabled (always 401).
 */
export function mountPageRoutes(app: Hono, operatorToken: string | null = null): void {
  const requireOperator = (c: Context) =>
    checkOperatorAuth(c.req.header("authorization"), operatorToken)
      ? null
      : c.json({ error: "unauthorized", message: "operator token required (Authorization: Bearer …)" }, 401);

  const leases = new Map<string, { crew: number; mac: number }>();
  const leaseFor = (channel: string) => {
    const at = Date.now();
    for (const [id, lease] of leases) {
      if (Math.max(lease.crew, lease.mac) < at) leases.delete(id);
    }
    let lease = leases.get(channel);
    if (!lease) {
      if (leases.size >= 4096) return;
      lease = { crew: 0, mac: 0 };
      leases.set(channel, lease);
    }
    return lease;
  };

  app.get("/api/pages/:channelId/sound", (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    return c.json({ muted: soundMuted(channel) });
  });
  app.post("/api/pages/:channelId/sound", async (c) => {
    const channel = c.req.param("channelId");
    const data = await body(c);
    if (!CHANNEL_RE.test(channel) || typeof data?.muted !== "boolean" ||
        c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "bad_request" }, 400);
    setSoundMuted(channel, data.muted);
    await broadcast(getOrCreateChannel(channel), { type: "sound", muted: data.muted });
    return c.json({ muted: data.muted });
  });
  app.post("/api/pages/:channelId/sound-presence", async (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    const value = await body(c);
    const client = value?.client;
    // Only native clients and the packaged Crew background publish presence.
    if (client !== "crew" && client !== "mac") return c.json({ error: "bad_client" }, 400);
    const lease = leaseFor(channel);
    if (!lease) return c.json({ error: "busy" }, 429);
    lease[client] = value?.active === false ? 0 : Date.now() + 15_000;
    return c.json({ active: true });
  });
  app.post("/api/pages/:channelId/:signalId/ring", async (c) => {
    const { channelId, signalId } = c.req.param();
    if (!CHANNEL_RE.test(channelId) || !SIGNAL_RE.test(signalId)) return c.json({ error: "bad_id" }, 400);
    const request = await body(c);
    const client = request?.client;
    if (typeof request?.reservation === "string" && typeof request.played === "boolean") {
      return c.json({ confirmed: finishRing(channelId, signalId, request.reservation, request.played) });
    }
    const lease = leases.get(channelId);
    const now = Date.now();
    const owner = lease && lease.crew > now ? "crew" : lease && lease.mac > now ? "mac" : "web";
    if (owner !== client) return c.json({ play: false });
    if (request?.confirm !== true) return c.json({ play: claimRing(channelId, signalId) });
    const reservation = reserveRing(channelId, signalId);
    return c.json(reservation ? { play: true, reservation } : { play: false });
  });

  app.get("/api/pages/:channelId", (c) => {
    const channelId = c.req.param("channelId");
    if (!CHANNEL_RE.test(channelId)) return c.json({ error: "bad_request", message: "bad channel id" }, 400);
    const id = c.req.query("id");
    if (id !== undefined) {
      const p = getPage(channelId, id);
      if (!p) return c.json({ error: "not_found", message: "no such page in this channel" }, 404);
      return c.json({ channelId, page: p, liveness: liveness(channelId) });
    }
    return c.json({ channelId, pages: listPages(channelId), liveness: liveness(channelId) });
  });

  app.post("/api/pages/:channelId/:signalId/ack", async (c) => {
    const { channelId, signalId } = c.req.param();
    if (!CHANNEL_RE.test(channelId) || !SIGNAL_RE.test(signalId)) return c.json({ error: "bad_request", message: "bad id" }, 400);
    const r = ackPage(channelId, signalId);
    if (!r.ok) return c.json({ error: r.status === 404 ? "not_found" : "bad_request", message: r.message }, r.status);
    if (r.changed) await broadcastPage(r.page);
    // A Crew drill page clears itself on ACK, so a drill never leaves a pending item.
    if (r.changed && r.page.demonstration && r.page.source.startsWith("drill/")) {
      const cleared = resolvePage(channelId, signalId, "logged");
      if (cleared.ok && cleared.changed) {
        await broadcastPage(cleared.page);
        return c.json({ channelId, page: cleared.page, changed: true });
      }
    }
    return c.json({ channelId, page: r.page, changed: r.changed });
  });

  app.post("/api/pages/:channelId/:signalId/resolve", async (c) => {
    const { channelId, signalId } = c.req.param();
    if (!CHANNEL_RE.test(channelId) || !SIGNAL_RE.test(signalId)) return c.json({ error: "bad_request", message: "bad id" }, 400);
    const b = await body(c);
    if (!b) return c.json({ error: "invalid_json", message: "Body must be valid JSON." }, 400);
    const r = resolvePage(channelId, signalId, b.resolution);
    if (!r.ok) return c.json({ error: r.status === 404 ? "not_found" : "bad_request", message: r.message }, r.status);
    if (r.changed) await broadcastPage(r.page);
    return c.json({ channelId, page: r.page, changed: r.changed });
  });

  // REQ-98: operator heartbeat. Only the operator's own MCP process sends it.
  app.post("/api/presence/:channelId", async (c) => {
    const denied = requireOperator(c);
    if (denied) return denied;
    const channelId = c.req.param("channelId");
    if (!CHANNEL_RE.test(channelId)) return c.json({ error: "bad_request", message: "bad channel id" }, 400);
    const b = await body(c);
    if (!b || b.role !== "operator" || typeof b.instance !== "string" || !INSTANCE_RE.test(b.instance)) {
      return c.json({ error: "bad_request", message: '`role` must be "operator" and `instance` match [A-Za-z0-9._:-]{1,64}' }, 400);
    }
    const wasFresh = liveness(channelId).operatorFresh;
    touchPresence(channelId, b.instance);
    const live = liveness(channelId);
    if (!wasFresh) await broadcast(getOrCreateChannel(channelId), { type: "liveness", liveness: live });
    return c.json({ channelId, liveness: live });
  });

  // REQ-104: worker reports (from the operator's SubagentStop hook). Never feeds presence.
  app.post("/api/events/:channelId", async (c) => {
    const denied = requireOperator(c);
    if (denied) return denied;
    const channelId = c.req.param("channelId");
    if (!CHANNEL_RE.test(channelId)) return c.json({ error: "bad_request", message: "bad channel id" }, 400);
    const b = await body(c);
    if (!b || b.kind !== "worker-stop" || typeof b.agent !== "string" || !AGENT_RE.test(b.agent)) {
      return c.json({ error: "bad_request", message: '`kind` must be "worker-stop" and `agent` a short name' }, 400);
    }
    const dutyId = typeof b.dutyId === "string" && DUTY_RE.test(b.dutyId) ? b.dutyId : undefined;
    const status = typeof b.status === "string" ? b.status.replace(/[^A-Za-z-]/g, "").slice(0, 20) : undefined;
    const e = recordWorkerEvent(channelId, { kind: "worker-stop", agent: b.agent, ...(dutyId ? { dutyId } : {}), ...(status ? { status } : {}) });
    const live = liveness(channelId);
    await broadcast(getOrCreateChannel(channelId), { type: "liveness", liveness: live });
    return c.json({ channelId, event: e, liveness: live }, 202);
  });
}
