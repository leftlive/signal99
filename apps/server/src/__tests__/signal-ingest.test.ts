import { describe, it, expect, beforeEach } from "vitest";
import { channels, getOrCreateChannel } from "../store.js";
import { ingestSignal, validateLink, validateDedupKey } from "../signal-ingest.js";

function capture(channelId: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  getOrCreateChannel(channelId).clients.add(async (e) => {
    events.push(e);
  });
  return events;
}

describe("ingestSignal (spec 04: link + dedup_key, spec 03 compatibility)", () => {
  beforeEach(() => {
    channels.clear();
  });

  it("REQ-78: a spec 03 body returns exactly the spec 03 fields and broadcasts once", async () => {
    const events = capture("c1");
    const r = await ingestSignal("c1", { source: "mcp", sender: "mcp:page_user", content: "Stripe webhook 504 timeout on prod" });
    expect(r.status).toBe(202);
    expect(Object.keys(r.body).sort()).toEqual(["channelId", "id", "queued", "triage"]);
    if (r.status !== 202) throw new Error("unreachable");
    expect(r.body.queued).toBe(true);
    expect(r.body.triage.decision).toBe("PENDING");
    expect(r.body.triage.urgency_code).toBe("");
    expect(events).toHaveLength(1);
    const sig = events[0]!.signal as Record<string, unknown>;
    expect(sig).not.toHaveProperty("link");
    expect(sig).not.toHaveProperty("dedupKey");
  });

  it("REQ-74: stores the link beside the telegram and never inside pager_text", async () => {
    const events = capture("c2");
    const link = "http://localhost:8799/evidence/c2/d1/#ready";
    const r = await ingestSignal("c2", { source: "kiro-operator", content: "FIX-SLUG done - tests pass, review", urgency_hint: "200", link }, "operator");
    expect(r.status).toBe(202);
    const sig = events[0]!.signal as { link: string; triage: { pager_text: string } };
    expect(sig.link).toBe(link);
    expect(sig.triage.pager_text).toBe("FIX-SLUG DONE - TESTS PASS REVIEW");
    expect(sig.triage.pager_text).not.toContain("HTTP");
  });

  it.each([
    ["javascript:alert(1)"],
    ["file:///etc/passwd"],
    ["/relative/path"],
    [""],
    [42],
    ["http://x/" + "a".repeat(2100)],
  ])("REQ-74: rejects link %j with 400 and broadcasts nothing", async (link) => {
    const events = capture("c3");
    const r = await ingestSignal("c3", { source: "x", content: "deploy done", link });
    expect(r.status).toBe(400);
    expect(events).toHaveLength(0);
  });

  it("REQ-77: same dedup_key returns the original id and triage, duplicate: true, no second broadcast", async () => {
    const events = capture("c4");
    const body = { source: "kiro-operator", content: "FIX-SLUG done - tests pass", dedup_key: "duty:d1:ready:abc12345" };
    const first = await ingestSignal("c4", body);
    const second = await ingestSignal("c4", body);
    if (first.status !== 202 || second.status !== 202) throw new Error("expected 202");
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.triage).toEqual(first.body.triage);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.queued).toBe(false);
    expect(events).toHaveLength(1);
    expect(getOrCreateChannel("c4").signals).toHaveLength(1);
  });

  it("REQ-77: concurrent duplicates resolve to one signal", async () => {
    const events = capture("c5");
    const body = { source: "kiro-operator", content: "BUILD green - deploy complete", dedup_key: "k-concurrent" };
    const results = await Promise.all([ingestSignal("c5", body), ingestSignal("c5", body), ingestSignal("c5", body)]);
    const ids = new Set(results.map((r) => (r.status === 202 ? r.body.id : "x")));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.status === 202 && r.body.duplicate).length).toBe(2);
    expect(events).toHaveLength(1);
  });

  it("REQ-77: different keys or no key are not deduplicated", async () => {
    const events = capture("c6");
    await ingestSignal("c6", { source: "s", content: "build green", dedup_key: "a" });
    await ingestSignal("c6", { source: "s", content: "build green", dedup_key: "b" });
    await ingestSignal("c6", { source: "s", content: "build green" });
    await ingestSignal("c6", { source: "s", content: "build green" });
    expect(events).toHaveLength(4);
  });

  it("REQ-77: dedup is per channel", async () => {
    const a = await ingestSignal("c7a", { source: "s", content: "build green", dedup_key: "same" });
    const b = await ingestSignal("c7b", { source: "s", content: "build green", dedup_key: "same" });
    if (a.status !== 202 || b.status !== 202) throw new Error("expected 202");
    expect(b.body.duplicate).toBeUndefined();
    expect(b.body.id).not.toBe(a.body.id);
  });

  it("REQ-77: rejects malformed dedup_key", async () => {
    const r = await ingestSignal("c8", { source: "s", content: "build green", dedup_key: "has space" });
    expect(r.status).toBe(400);
  });

  it("an ordinary event is recorded before the Kiro decision", async () => {
    const events = capture("c9");
    const r = await ingestSignal("c9", { source: "slack", content: "lunch?" });
    if (r.status !== 202) throw new Error("expected 202");
    expect(r.body.triage.decision).toBe("PENDING");
    expect((events[0]!.signal as { triage: { decision: string } }).triage.decision).toBe("PENDING");
  });

  it("keeps the spec 01 validation messages", async () => {
    expect((await ingestSignal("c10", { content: "x" })).status).toBe(400);
    expect((await ingestSignal("c10", { source: "x" })).status).toBe(400);
    expect((await ingestSignal("c10", { source: "x", content: "y", sender: 1 })).status).toBe(400);
  });
});

describe("validators", () => {
  it("validateLink normalizes and accepts http(s)", () => {
    expect(validateLink("https://example.com/a#b")).toEqual({ ok: true, link: "https://example.com/a#b" });
    expect(validateLink(undefined)).toEqual({ ok: true });
    expect(validateLink("ftp://x").ok).toBe(false);
  });
  it("validateDedupKey", () => {
    expect(validateDedupKey("duty:abc.1_2-3")).toEqual({ ok: true, key: "duty:abc.1_2-3" });
    expect(validateDedupKey("x".repeat(129)).ok).toBe(false);
  });
});
