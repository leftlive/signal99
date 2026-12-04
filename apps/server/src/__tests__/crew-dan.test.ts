// Dead-Line Dan in Crew: the webhook address he hands out, and the mechanical
// session watch that feeds ordinary triage once per wait.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webhookInfo } from "../crew-dan.js";
import { classify, createWatch, eventText, isWatched, PAGER_SLOT, type SlotView } from "../crew-watch.js";

const ingest = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, next: 0 }));
vi.mock("../signal-ingest.js", () => ({
  ingestSignal: vi.fn(async (_channel: string, body: Record<string, unknown>) => {
    ingest.calls.push(body);
    return { status: 202, body: { id: `sig_test_${++ingest.next}` } };
  }),
}));
const resolved = vi.hoisted(() => [] as string[]);
vi.mock("../pages.js", () => ({
  getPage: (_channel: string, id: string) => ({ signalId: id, crewWatch: true, state: resolved.includes(id) ? "resolved" : "ringing" }),
  listPages: () => [],
  resolvePage: (_channel: string, id: string, resolution: string) => {
    resolved.push(id);
    return { ok: true, changed: true, page: { signalId: id, state: "resolved", resolution } };
  },
}));
vi.mock("../page-routes.js", () => ({ broadcastPage: vi.fn(async () => {}) }));
const gate = vi.hoisted(() => ({ fn: (_signal: { id: string; source: string; channelId: string; crewWatch?: true }) => true }));
vi.mock("../analysis-queue.js", () => ({
  readQueuedSignal: () => undefined,
  setPageGate: (fn: typeof gate.fn) => { gate.fn = fn; },
}));

const dirs: string[] = [];
beforeEach(() => { ingest.calls.length = 0; ingest.next = 0; resolved.length = 0; });
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const now = Date.parse("2026-12-04T12:00:00Z");
const slot = (over: Partial<SlotView>): SlotView => ({
  key: "chat-1-1", title: "Refactor auth", agent: "kirocrew", running: false, waiting_for_input: false,
  last_agent_ts: "2026-12-04T11:58:00Z", last_activity_ts: "2026-12-04T11:58:00Z", ...over,
});

describe("webhookInfo", () => {
  it("uses the Crew app origin, which survives a backend port change", () => {
    const info = webhookInfo("dan-prototype", 9103, { KIROCREW_GATEWAY_ORIGIN: "http://127.0.0.1:5476" });
    expect(info.url).toBe("http://signal99.apps.localhost:5476/api/signal/dan-prototype");
    expect(info.directUrl).toBe("http://127.0.0.1:9103/api/signal/dan-prototype");
    expect(info.stable).toBe(true);
    expect(info.curl).toContain(info.url);
  });

  it("falls back to the direct port without a loopback gateway origin", () => {
    for (const origin of [undefined, "https://crew.example.com", "not a url"]) {
      expect(webhookInfo("dan-prototype", 9103, origin ? { KIROCREW_GATEWAY_ORIGIN: origin } : {}).stable).toBe(false);
    }
  });
});

describe("mechanical session filter", () => {
  it("names the states that may need the user", () => {
    expect(classify(slot({ pending_approval: true }), now)).toBe("approval");
    expect(classify(slot({ needs_input: true }), now)).toBe("question");
    expect(classify(slot({ unread_failed: true }), now)).toBe("error");
    expect(classify(slot({ waiting_for_input: true }), now)).toBe("waiting");
    expect(classify(slot({ running: true }), now)).toBeNull();
    expect(classify(slot({ running: true, last_activity_ts: "2026-12-04T11:00:00Z" }), now)).toBe("stalled");
    expect(classify(slot({ waiting_for_input: true, last_agent_ts: "" }), now)).toBeNull();
  });

  it("skips Dan's own chat, app and scheduled sessions, and ignored names", () => {
    expect(isWatched(slot({}), [])).toBe(true);
    expect(isWatched(slot({ key: PAGER_SLOT }), [])).toBe(false);
    expect(isWatched(slot({ agent: "signal99-pager-sender" }), [])).toBe(false);
    for (const key of ["cron-abc", "workflow-1", "hook:x", "signal99-pager-other"]) expect(isWatched(slot({ key }), [])).toBe(false);
    expect(isWatched(slot({ mode: "conductor" }), [])).toBe(false);
    expect(isWatched(slot({ title: "Update docs site" }), ["docs"])).toBe(false);
  });

  it("writes a bounded event", () => {
    const text = eventText(slot({ last_message: "x".repeat(2000) }), "waiting");
    expect(text).toBe(`Crew session is idle and waiting for the user's reply. Title: "Refactor auth". Recent preview: "${"x".repeat(240)}".`);
  });
});

describe("watch rounds", () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), "s99-watch-"));
    dirs.push(dir);
    return { dir, watch: createWatch(dir, "dan-prototype") };
  };

  it("submits each wait once, links the session, and resolves when it stops waiting", async () => {
    vi.useFakeTimers({ now });
    try {
      const { dir, watch } = setup();
      const waiting = slot({ waiting_for_input: true });
      const chatter = slot({ key: "chat-2-2", title: "Pizza", waiting_for_input: true });
      const first = await watch.round([waiting, chatter, slot({ key: PAGER_SLOT, waiting_for_input: true })], "http://localhost:5476");
      expect(first.watching).toBe(2);
      expect(ingest.calls.map((call) => call.source)).toEqual(["crew-session", "crew-session"]);
      expect(ingest.calls[0]!.link).toMatch(/^http:\/\/localhost:5476\/chat\?sid=chat-/);
      expect(statSync(join(dir, "session-watch.json")).mode & 0o777).toBe(0o600);

      await watch.round([waiting, chatter]);
      expect(ingest.calls).toHaveLength(2);

      // The user replied in "Refactor auth": it is running again, so its page resolves as done.
      await watch.round([{ ...waiting, waiting_for_input: false, running: true }, chatter]);
      expect(resolved).toEqual(["sig_test_1"]);

      // It stops again later: a new wait, a new event.
      await watch.round([{ ...waiting, last_agent_ts: "2026-12-04T11:59:30Z", last_activity_ts: "2026-12-04T11:59:30Z" }, chatter]);
      expect(ingest.calls).toHaveLength(3);

      // A session missing from the list (closed, filtered or a partial response) keeps its page.
      await watch.round([]);
      expect(resolved).not.toContain("sig_test_2");
      await watch.round([{ ...waiting, last_agent_ts: "2026-12-04T11:59:30Z", last_activity_ts: "2026-12-04T11:59:30Z" }]);
      expect(resolved).not.toContain("sig_test_2");
      expect(ingest.calls).toHaveLength(3);
      // Back in the list and still on the same wait: nothing changes. Once it stops waiting, it resolves.
      await watch.round([{ ...chatter }]);
      expect(resolved).not.toContain("sig_test_2");
      await watch.round([{ ...chatter, waiting_for_input: false, running: true }]);
      expect(resolved).toContain("sig_test_2");
    } finally { vi.useRealTimers(); }
  });

  it("lets a late verdict page only while its session is on the same wait", async () => {
    vi.useFakeTimers({ now });
    try {
      const { watch } = setup();
      const waiting = slot({ waiting_for_input: true });
      await watch.round([waiting]);
      const first = { id: "sig_test_1", source: "crew-session", sender: "crew:session-watch", channelId: "dan-prototype", crewWatch: true as const };
      expect(gate.fn(first)).toBe(true);
      // Missing from one list: still the same wait, still allowed.
      await watch.round([]);
      expect(gate.fn(first)).toBe(true);
      // The user replied before the verdict came back.
      await watch.round([{ ...waiting, waiting_for_input: false, running: true }]);
      expect(gate.fn(first)).toBe(false);
      // A new wait gets a new event; the old verdict still may not page.
      await watch.round([{ ...waiting, last_agent_ts: "2026-12-04T11:59:30Z", last_activity_ts: "2026-12-04T11:59:30Z" }]);
      expect(gate.fn(first)).toBe(false);
      expect(gate.fn({ ...first, id: "sig_test_2" })).toBe(true);
      expect(gate.fn({ id: "other", source: "webhook", channelId: "dan-prototype" })).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("does nothing while off, honours ignore, and keeps state across restarts", async () => {
    vi.useFakeTimers({ now });
    try {
      const { dir, watch } = setup();
      watch.control("off");
      expect((await watch.round([slot({ waiting_for_input: true })])).submitted).toEqual([]);
      watch.control("on");
      watch.control("ignore", "refactor");
      expect((await watch.round([slot({ waiting_for_input: true })])).watching).toBe(0);
      const again = createWatch(dir, "dan-prototype");
      expect(again.status().ignored).toEqual(["refactor"]);
      expect(() => again.control("ignore", " ")).toThrow();
      expect(ingest.calls).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it("does not page old waits from before the watch started", async () => {
    vi.useFakeTimers({ now });
    try {
      const { watch } = setup();
      await watch.round([slot({ waiting_for_input: true, last_agent_ts: "2026-12-01T10:00:00Z", last_activity_ts: "2026-12-01T10:00:00Z" })]);
      expect(ingest.calls).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });
});
