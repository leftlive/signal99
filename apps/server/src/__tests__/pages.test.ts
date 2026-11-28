// Spec 05 A: server-side page state (REQ-90–93, REQ-95). Real Hono routes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { channels, getOrCreateChannel } from "../store.js";
import { ingestSignal } from "../signal-ingest.js";
import { mountPageRoutes } from "../page-routes.js";
import {
  _setClock,
  configurePersistence,
  listPages,
  liveness,
  pendingCount,
  resetPages,
  resolveByEvidence,
  MAX_RESOLVED,
} from "../pages.js";

const OP_TOKEN = "t".repeat(40);
const app = new Hono();
mountPageRoutes(app, OP_TOKEN);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const J = async (r: Response | Promise<Response>): Promise<Record<string, any>> => (await (await r).json()) as Record<string, any>;
const post = (path: string, body?: unknown, auth?: string) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const op = `Bearer ${OP_TOKEN}`;

async function page(chId: string, content = "Stripe webhook 504 timeout on prod", extra: Record<string, unknown> = {}) {
  const r = await ingestSignal(chId, { source: "t", content, ...extra });
  if (r.status !== 202) throw new Error("ingest failed");
  return r.body.id;
}

let t = Date.parse("2026-11-28T10:00:00Z");
beforeEach(() => {
  channels.clear();
  resetPages();
  t = Date.parse("2026-11-28T10:00:00Z");
  _setClock(() => new Date(t));
  configurePersistence(undefined);
});
afterEach(() => _setClock(() => new Date()));

describe("page lifecycle (REQ-90/91)", () => {
  it("PASS creates a ringing page; DROP and dedup duplicates do not", async () => {
    const id = await page("a");
    await ingestSignal("a", { source: "t", content: "lunch?" });
    await ingestSignal("a", { source: "t", content: "build green", dedup_key: "k" });
    await ingestSignal("a", { source: "t", content: "build green", dedup_key: "k" });
    const ps = listPages("a");
    expect(ps.map((p) => p.state)).toEqual(["ringing", "ringing"]);
    expect(ps.find((p) => p.signalId === id)!.code).toBe("911");
  });

  it("ACK silences but keeps it pending; resolve removes it; both idempotent", async () => {
    const id = await page("a");
    const ack = await J(post(`/api/pages/a/${id}/ack`));
    expect(ack.page.state).toBe("acked");
    expect(ack.changed).toBe(true);
    expect((await J(post(`/api/pages/a/${id}/ack`))).changed).toBe(false);
    expect(pendingCount("a")).toBe(1);
    const r = await J(post(`/api/pages/a/${id}/resolve`, { resolution: "done" }));
    expect(r.page).toMatchObject({ state: "resolved", resolution: "done" });
    const again = await J(post(`/api/pages/a/${id}/resolve`, { resolution: "logged" }));
    expect(again.page.resolution).toBe("done"); // first resolution wins
    expect(pendingCount("a")).toBe(0);
    expect((await J(post(`/api/pages/a/${id}/ack`))).page.state).toBe("resolved"); // ACK never reopens
  });

  it("404 for unknown or other-channel page, 400 for bad resolution or ids", async () => {
    const id = await page("a");
    expect((await post(`/api/pages/b/${id}/ack`)).status).toBe(404);
    expect((await post(`/api/pages/a/sig_x_1/ack`)).status).toBe(404);
    expect((await post(`/api/pages/a/${id}/resolve`, { resolution: "accept" })).status).toBe(400);
    expect((await post(`/api/pages/a/${id}/resolve`)).status).toBe(400);
    expect((await post(`/api/pages/a/..%2f/ack`)).status).toBe(400);
  });

  it("transitions broadcast a `page` event", async () => {
    const id = await page("a");
    const events: Array<Record<string, unknown>> = [];
    getOrCreateChannel("a").clients.add(async (e) => {
      events.push(e);
    });
    await post(`/api/pages/a/${id}/ack`);
    await post(`/api/pages/a/${id}/resolve`, { resolution: "logged" });
    expect(events.map((e) => [e.type, (e.page as { state: string }).state])).toEqual([
      ["page", "acked"],
      ["page", "resolved"],
    ]);
  });

  it("pending pages are never evicted by the signal window; resolved ones are capped", async () => {
    const first = await page("a");
    for (let i = 0; i < 60; i++) await ingestSignal("a", { source: "t", content: "lunch?" });
    expect(getOrCreateChannel("a").signals.find((s) => s.id === first)).toBeUndefined();
    expect(listPages("a").find((p) => p.signalId === first)?.state).toBe("ringing");
    for (let i = 0; i < MAX_RESOLVED + 10; i++) {
      const id = await page("a", `deploy ${i} done green`);
      t += 1000;
      await post(`/api/pages/a/${id}/resolve`, { resolution: "logged" });
    }
    expect(listPages("a").filter((p) => p.state === "resolved")).toHaveLength(MAX_RESOLVED);
    expect(pendingCount("a")).toBe(1);
  });
});

describe("restore and persistence (REQ-92/93)", () => {
  it("GET /api/pages lists pending first, with liveness", async () => {
    const a = await page("a");
    t += 1000;
    const b = await page("a", "Kiro blocked waiting approval");
    await post(`/api/pages/a/${a}/ack`);
    const j = await J(app.request("/api/pages/a"));
    expect(j.pages.map((p: { signalId: string }) => p.signalId)).toEqual([b, a]);
    expect(j.liveness.pending).toBe(2);
    expect((await J(app.request(`/api/pages/a?id=${a}`))).page.state).toBe("acked");
  });

  it("state file survives a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pages-"));
    const f = join(dir, "state.json");
    configurePersistence(f);
    const id = await page("a");
    await post(`/api/pages/a/${id}/ack`);
    expect(JSON.parse(readFileSync(f, "utf8")).version).toBe(1);
    resetPages(); // simulate process restart
    configurePersistence(f);
    expect(listPages("a")).toMatchObject([{ signalId: id, state: "acked" }]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("evidence-scoped resolve (REQ-102) and duty independence (REQ-95)", () => {
  it("resolves only this channel's pages linking this duty", async () => {
    const mine = await page("a", "X done tests pass", { link: "http://h/evidence/a/duty-one/#ready" });
    const other = await page("a", "Y done tests pass", { link: "http://h/evidence/a/duty-two/#ready" });
    const nolink = await page("a", "Z done green");
    const res = resolveByEvidence("a", "duty-one");
    expect(res.map((p) => p.signalId)).toEqual([mine]);
    expect(listPages("a").filter((p) => p.state !== "resolved").map((p) => p.signalId).sort()).toEqual([other, nolink].sort());
    expect(resolveByEvidence("b", "duty-one")).toEqual([]);
  });
});

describe("presence and worker events (REQ-98)", () => {
  it("only the operator heartbeat makes OP fresh; worker events never do", async () => {
    expect(liveness("a").operatorFresh).toBe(false);
    const w = await post("/api/events/a", { kind: "worker-stop", agent: "signal99-worker", dutyId: "slug-fix-12", status: "done" }, op);
    expect(w.status).toBe(202);
    expect(liveness("a").operatorFresh).toBe(false);
    expect(liveness("a").lastWorker).toMatchObject({ agent: "signal99-worker", dutyId: "slug-fix-12" });
    expect((await post("/api/presence/a", { role: "operator", instance: "op-1" }, op)).status).toBe(200);
    expect(liveness("a").operatorFresh).toBe(true);
    t += 46_000;
    expect(liveness("a").operatorFresh).toBe(false);
  });

  it("rejects bad presence and event bodies", async () => {
    expect((await post("/api/presence/a", { role: "worker", instance: "x" }, op)).status).toBe(400);
    expect((await post("/api/presence/a", { role: "operator", instance: "a b" }, op)).status).toBe(400);
    expect((await post("/api/events/a", { kind: "page", agent: "x" }, op)).status).toBe(400);
  });

  it("REQ-98a: presence and worker events need the operator token; readers do not", async () => {
    const id = await page("a");
    for (const auth of [undefined, "Bearer wrong-token-but-long-enough-xxxxxxxx", `Basic ${OP_TOKEN}`, `Bearer ${OP_TOKEN}x`]) {
      expect((await post("/api/presence/a", { role: "operator", instance: "op-1" }, auth)).status).toBe(401);
      expect((await post("/api/events/a", { kind: "worker-stop", agent: "w" }, auth)).status).toBe(401);
    }
    expect(liveness("a").operatorFresh).toBe(false);
    expect(liveness("a").lastWorker).toBeNull();
    // Reader actions stay open with only the channel id.
    expect((await app.request("/api/pages/a")).status).toBe(200);
    expect((await post(`/api/pages/a/${id}/ack`)).status).toBe(200);
    // The token never appears in any response.
    const r = await (await post("/api/presence/a", { role: "operator", instance: "op-1" }, op)).text();
    expect(r).not.toContain(OP_TOKEN);
  });

  it("REQ-98a: with no operator token configured, operator writes are always refused", async () => {
    const closed = new Hono();
    mountPageRoutes(closed, null);
    const r = await closed.request("/api/presence/a", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " },
      body: JSON.stringify({ role: "operator", instance: "op-1" }),
    });
    expect(r.status).toBe(401);
  });
});
