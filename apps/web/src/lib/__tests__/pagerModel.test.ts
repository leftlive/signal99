import { describe, expect, it } from "vitest";
import {
  applyInit,
  canAck,
  canLog,
  canSnooze,
  channelOf,
  cursorAfter,
  evidenceOf,
  hostOf,
  isSnoozed,
  lcdText,
  mergePage,
  newRings,
  pendingPages,
  snoozeMs,
  stateLabel,
  upsert,
  type PagerPage,
} from "../pagerModel";

const pg = (id: string, at: string, state: PagerPage["state"] = "ringing", link?: string): PagerPage => ({
  signalId: id,
  channelId: "duty",
  code: "200",
  text: "SLUGFIX DONE - TESTS PASS REVIEW",
  source: "kiro-operator",
  receivedAt: at,
  state,
  ...(link ? { link } : {}),
});

describe("host and channel", () => {
  it("native bridge wins; embed=1 is the judge-page iframe; otherwise web", () => {
    expect(hostOf("?ch=duty&embed=1", true)).toBe("native");
    expect(hostOf("?ch=duty&embed=1", false)).toBe("embed");
    expect(hostOf("?ch=duty", false)).toBe("web");
  });
  it("ch (Spec 06) or channel; invalid falls back to demo", () => {
    expect(channelOf("?ch=duty")).toBe("duty");
    expect(channelOf("?channel=c-1")).toBe("c-1");
    expect(channelOf("?ch=../x")).toBe("demo");
    expect(channelOf("")).toBe("demo");
  });
});

describe("pending list and browsing", () => {
  it("pending newest first; resolved excluded; cursor follows the same page", () => {
    const a = pg("sig_a_1", "2026-11-28T10:00:00Z");
    const b = pg("sig_b_2", "2026-11-28T10:01:00Z", "acked");
    const c = pg("sig_c_3", "2026-11-28T10:02:00Z", "resolved");
    const p = pendingPages([a, b, c]);
    expect(p.map((x) => x.signalId)).toEqual(["sig_b_2", "sig_a_1"]);
    expect(cursorAfter("sig_a_1", p)).toBe(1);
    expect(cursorAfter("sig_c_3", p)).toBe(0);
    expect(cursorAfter(null, [])).toBe(0);
    expect(upsert([a], { ...a, state: "acked" })[0]!.state).toBe("acked");
  });
});

describe("ring once (no duplicate sound across reconnects)", () => {
  it("only unseen ringing pages ring; acked pages from init never ring", () => {
    const seen = new Set<string>();
    expect(newRings(seen, [pg("sig_a_1", "t"), pg("sig_b_2", "t", "acked")]).map((p) => p.signalId)).toEqual(["sig_a_1"]);
    expect(newRings(seen, [pg("sig_a_1", "t")])).toEqual([]); // reconnect init: already seen
  });
});

describe("evidence entry only when usable", () => {
  const O = "http://127.0.0.1:8799";
  it("own-channel evidence on this server and external http(s) links; nothing else", () => {
    expect(evidenceOf(pg("x", "t", "ringing", "http://localhost:8799/evidence/duty/slug-fix-17/#ready"), "duty", O)).toMatch(/slug-fix-17/);
    expect(evidenceOf(pg("x", "t", "ringing", "http://localhost:8799/evidence/other/d/#ready"), "duty", O)).toBeNull();
    expect(evidenceOf(pg("x", "t", "ringing", "http://evil.example/evidence/duty/d/"), "duty", O)).toBeNull();
    expect(evidenceOf(pg("x", "t", "ringing", "http://127.0.0.1:9999/evidence/duty/d/"), "duty", O)).toBeNull();
    expect(evidenceOf(pg("x", "t", "ringing", "javascript:alert(1)"), "duty", O)).toBeNull();
    expect(evidenceOf(pg("x", "t"), "duty", O)).toBeNull();
    expect(evidenceOf(undefined, "duty", O)).toBeNull();
    expect(evidenceOf(pg("x", "t", "ringing", "https://github.com/o/r/pull/1"), "duty", O)).toBe("https://github.com/o/r/pull/1");
  });
});

describe("text", () => {
  it("LCD text is the protocol telegram, at most 40 chars", () => {
    expect(lcdText(pg("x", "t"))).toBe("200 SLUGFIX DONE - TESTS PASS REVIEW");
    expect(lcdText({ ...pg("x", "t"), text: "x".repeat(80) })).toHaveLength(40);
  });
  it("state labels and snooze length", () => {
    expect(stateLabel(pg("x", "t"), undefined, 0)).toBe("RINGING");
    expect(stateLabel(pg("x", "t", "acked"), undefined, 0)).toBe("ACKED - PENDING");
    expect(stateLabel(pg("x", "t"), 5000, 1000)).toBe("SNOOZED");
    expect(snoozeMs("demo")).toBe(10_000);
    expect(snoozeMs("duty")).toBe(900_000);
  });
});

describe("authoritative state across hosts (item #23 review)", () => {
  it("a late update never moves a page backwards; resolved is terminal", () => {
    const ringing = pg("sig_a_1", "t");
    const acked = { ...ringing, state: "acked" as const };
    const resolved = { ...ringing, state: "resolved" as const, resolution: "logged" as const };
    expect(mergePage(acked, ringing).state).toBe("acked");
    expect(mergePage(resolved, acked)).toBe(resolved);
    expect(mergePage(resolved, ringing)).toBe(resolved);
    expect(mergePage(ringing, acked).state).toBe("acked");
    expect(upsert([resolved], ringing)[0]!.state).toBe("resolved");
  });
  it("init replaces the list but cannot regress a page seen to advance", () => {
    const a = pg("sig_a_1", "t");
    const b = pg("sig_b_2", "t");
    const next = applyInit([{ ...a, state: "acked" }, b], [a]);
    expect(next.map((p) => [p.signalId, p.state])).toEqual([["sig_a_1", "acked"]]);
  });
  it("keys follow server state; snooze only counts while ringing", () => {
    expect(canAck(pg("x", "t"))).toBe(true);
    expect(canAck(pg("x", "t", "acked"))).toBe(false);
    expect(canSnooze(pg("x", "t", "acked"))).toBe(false);
    expect(canLog(pg("x", "t", "acked"))).toBe(true);
    expect(canLog(pg("x", "t", "resolved"))).toBe(false);
    expect(canLog(undefined)).toBe(false);
    expect(isSnoozed(pg("x", "t"), 5000, 1000)).toBe(true);
    expect(isSnoozed(pg("x", "t", "acked"), 5000, 1000)).toBe(false);
    expect(stateLabel(pg("x", "t", "acked"), 5000, 1000)).toBe("ACKED - PENDING");
  });
});
