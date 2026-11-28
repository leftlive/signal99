import fc from "fast-check";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ackPage, configurePersistence, listPages, pendingCount, resetPages, resolvePage, _setClock,
  type PageRecord, type PageState, type Resolution } from "../pages.js";
import { ingestSignal } from "../signal-ingest.js";
import { channels, getOrCreateChannel, MAX_SIGNALS_PER_CHANNEL } from "../store.js";
import type { UrgencyCode } from "../triage.js";
import { propertyOptions } from "./property-options.js";

vi.mock("../triage.js", async (original) => {
  const real = await original<typeof import("../triage.js")>();
  return {
    ...real,
    triage: async (_directive: string, content: string) => ({
      decision: "PASS", urgency_code: content.slice(0, 3), pager_text: "PROPERTY TEST",
      reason: "stubbed PASS", mode: "local-fallback",
    }),
    effectiveMode: () => "local-fallback",
  };
});

const channel = "property";
const code = fc.constantFrom("911", "404", "200", "001");
const key = fc.option(fc.constantFrom("key-a", "key-b", "key-c"), { nil: undefined });
type ModelPage = { id: string; state: PageState; key?: string; urgency: UrgencyCode };
type Model = { pages: ModelPage[]; window: ModelPage[]; rings: number };
type Real = { rings: number; advances: number; file?: string };
type Command = fc.AsyncCommand<Model, Real>;

function setup(file?: string) {
  channels.clear();
  resetPages();
  configurePersistence(file);
  const real: Real = { rings: 0, advances: 0, file };
  _setClock(() => new Date(++real.advances));
  captureRings(real);
  return { model: { pages: [], window: [], rings: 0 }, real };
}

function captureRings(real: Real) {
  getOrCreateChannel(channel).clients.add(async (event) => {
    if (event.type === "signal" && event.page) real.rings++;
  });
}

afterEach(() => {
  configurePersistence(undefined);
  resetPages();
  channels.clear();
  _setClock(() => new Date());
  vi.restoreAllMocks();
});

function assertState(model: Model, real: Real) {
  expect(real.rings).toBe(model.rings);
  expect(pendingCount(channel)).toBe(model.pages.filter((page) => page.state !== "resolved").length);
  expect(new Map(listPages(channel).map((page) => [page.signalId, page.state])))
    .toEqual(new Map(model.pages.map((page) => [page.id, page.state])));
}

async function signal(model: Model, urgency: UrgencyCode, dedupKey?: string) {
  const duplicate = dedupKey && (
    model.pages.find((page) => page.state !== "resolved" && page.key === dedupKey)
    ?? model.window.find((page) => page.key === dedupKey)
  );
  const result = await ingestSignal(channel, { source: "property", content: urgency + " test", dedup_key: dedupKey });
  if (result.status !== 202) throw new Error("expected a valid signal");
  if (duplicate) {
    expect(result.body).toMatchObject({
      id: duplicate.id, duplicate: true, queued: false,
      triage: { urgency_code: duplicate.urgency, reason: "stubbed PASS", mode: "local-fallback" },
    });
    return;
  }
  expect(result.body.queued).toBe(true);
  const page: ModelPage = { id: result.body.id, state: "ringing", key: dedupKey, urgency };
  expect(model.pages.some(({ id }) => id === page.id)).toBe(false);
  model.pages.push(page);
  model.window.push(page);
  if (model.window.length > MAX_SIGNALS_PER_CHANNEL) model.window.shift();
  model.rings++;
}

function send(urgency: UrgencyCode, dedupKey?: string): Command {
  return {
    check: () => true,
    async run(model, real) {
      await signal(model, urgency, dedupKey);
      assertState(model, real);
    },
    toString: () => `signal(${urgency}, ${dedupKey ?? "-"})`,
  };
}

function transition(index: number, resolution?: Resolution): Command {
  const name = resolution ? "resolve" : "ack";
  return {
    check: (model) => model.pages.length > 0,
    async run(model, real) {
      const page = model.pages.at(index % model.pages.length)!;
      const apply = () => resolution ? resolvePage(channel, page.id, resolution) : ackPage(channel, page.id);
      const changed = resolution ? page.state !== "resolved" : page.state === "ringing";
      if (changed) page.state = resolution ? "resolved" : "acked";
      const result = apply();
      expect(result).toMatchObject({ ok: true, changed, page: { state: page.state } });
      if (!result.ok) throw new Error("expected an existing page");
      const snapshot: PageRecord = { ...result.page };
      expect(apply()).toEqual({ ok: true, changed: false, page: snapshot });
      assertState(model, real);
    },
    toString: () => `${name}(${index}${resolution ? ", " + resolution : ""})`,
  };
}

function noise(count: number): Command {
  return {
    check: () => true,
    async run(model, real) {
      for (let i = 0; i < count; i++) await signal(model, "001");
      assertState(model, real);
    },
    toString: () => `noise(${count})`,
  };
}

const commands = fc.commands([
  fc.tuple(code, key).map(([urgency, dedupKey]) => send(urgency, dedupKey)),
  fc.nat().map((index) => transition(index)),
  fc.tuple(fc.nat(), fc.constantFrom("done", "logged")).map(([index, resolution]) => transition(index, resolution)),
], { maxCommands: 24 });

describe("REQ-138 / REQ-139 / REQ-140 page state model", () => {
  it("tracks legal transitions, pending count, and idempotent calls after every command", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await fc.assert(fc.asyncProperty(commands, async (sequence) => {
      await fc.asyncModelRun(() => setup(), sequence);
    }), propertyOptions);
  });
});

describe("REQ-141 pending dedup across signal eviction", () => {
  it("suppresses duplicate ingest while ringing or ACKed and releases the evicted key on resolve", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await fc.assert(fc.asyncProperty(code, fc.constantFrom("key-a", "key-b"), fc.boolean(),
      fc.integer({ min: MAX_SIGNALS_PER_CHANNEL, max: MAX_SIGNALS_PER_CHANNEL + 12 }),
      async (urgency, dedupKey, acked, count) => {
        const first = send(urgency, dedupKey);
        await fc.asyncModelRun(() => setup(), [
          first, ...(acked ? [transition(0)] : []), noise(count), first, transition(0, "done"), first,
        ]);
      }), propertyOptions);
  });
});

describe("REQ-142 page state persistence", () => {
  it("keeps NAS v1 pending keys across upgrade and reload", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), "signal99-pbt-legacy-"));
    const file = join(dir, "state.json");
    const receivedAt = new Date(0).toISOString();
    try {
      writeFileSync(file, JSON.stringify({ version: 1, channels: { [channel]: { pages: [
        { signalId: "nas-page", channelId: channel, code: "404", text: "LEGACY PAGE", source: "test",
          receivedAt, state: "acked", ackedAt: receivedAt, dedupKey: "legacy" },
      ] } } }));
      const { real } = setup(file);
      const payload = { source: "property", content: "911 retry", dedup_key: "legacy" };
      const expected = { status: 202, body: {
        id: "nas-page", duplicate: true, queued: false,
        triage: { urgency_code: "404", pager_text: "LEGACY PAGE" },
      } };
      expect(await ingestSignal(channel, payload)).toMatchObject(expected);
      expect(real.rings).toBe(0);
      expect(listPages(channel)[0]).not.toHaveProperty("dedupKey");
      await ingestSignal(channel, { source: "property", content: "200 another page" });
      const reloaded = setup(file);
      expect(await ingestSignal(channel, payload)).toMatchObject(expected);
      expect(reloaded.real.rings).toBe(0);
      expect(resolvePage(channel, "nas-page", "done")).toMatchObject({ ok: true, changed: true });
      expect(await ingestSignal(channel, payload)).toMatchObject({ status: 202, body: { queued: true } });
      expect(reloaded.real.rings).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("restores complete pending records and state after save and load", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), "signal99-pbt-"));
    try {
      let trial = 0;
      await fc.assert(fc.asyncProperty(commands, async (sequence) => {
        const state = setup(join(dir, `state-${trial++}.json`));
        await fc.asyncModelRun(() => state, [send("200"), ...sequence, send("404", "restart"), transition(-1)]);
        const pending = listPages(channel).filter((page) => page.state !== "resolved").map((page) => ({ ...page }));
        resetPages();
        channels.clear();
        state.model.window = [];
        configurePersistence(state.real.file);
        captureRings(state.real);
        expect(listPages(channel).filter((page) => page.state !== "resolved")).toEqual(pending);
        await fc.asyncModelRun(() => state, [send("911", "restart")]);
      }), propertyOptions);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
