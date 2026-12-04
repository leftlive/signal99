import { describe, expect, it } from "vitest";
import {
  applyInit,
  browseCursor,
  canAck,
  canLog,
  canSnooze,
  channelOf,
  cursorAfter,
  evidenceOf,
  hostOf,
  initialPagerState,
  isSnoozed,
  lcdText,
  mergePage,
  newRings,
  pendingPages,
  receiveInit,
  receivePage,
  snoozeMs,
  stateLabel,
  upsert,
  type PagerPage,
  type PagerViewState,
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

describe("new incoming page auto-focus and memory browsing", () => {
  const currentOf = (s: PagerViewState) => {
    const p = pendingPages(s.pages);
    return p[cursorAfter(s.cursorId, p)];
  };

  it("immediately switches to a new ringing page over an older ringing or acked page, and still allows browsing back", () => {
    const p1: PagerPage = { ...pg("sig_1", "2026-12-02T10:00:00.000Z"), code: "404", text: "OLD 404" };
    const p2: PagerPage = { ...pg("sig_2", "2026-12-02T10:00:01.000Z"), code: "911", text: "NEW 911" };
    const p3: PagerPage = { ...pg("sig_3", "2026-12-02T10:00:02.000Z"), code: "200", text: "NEW 200" };

    let s = receiveInit(initialPagerState(), []);
    s = receivePage(s, p1);
    expect(currentOf(s)?.signalId).toBe("sig_1");

    // Scenario A: existing ringing page -> new page takes focus immediately.
    s = receivePage(s, p2);
    expect(currentOf(s)?.signalId).toBe("sig_2");

    // Scenario B: user browses to older page, then a new page arrives -> switches immediately.
    s = browseCursor(s, 1);
    expect(currentOf(s)?.signalId).toBe("sig_1");
    s = receivePage(s, p3);
    expect(currentOf(s)?.signalId).toBe("sig_3");

    // User can still browse back to older pages.
    s = browseCursor(s, 1);
    expect(currentOf(s)?.signalId).toBe("sig_2");
    s = browseCursor(s, 1);
    expect(currentOf(s)?.signalId).toBe("sig_1");
  });

  it("switches to a new page even after ACK or after browsing back to index 0", () => {
    const p1: PagerPage = { ...pg("sig_1", "2026-12-02T10:00:00.000Z"), code: "911", text: "FIRST 911" };
    const p2: PagerPage = { ...pg("sig_2", "2026-12-02T10:00:01.000Z"), code: "404", text: "SECOND 404" };
    const p3: PagerPage = { ...pg("sig_3", "2026-12-02T10:00:02.000Z"), code: "200", text: "THIRD 200" };

    let s = receiveInit(initialPagerState(), [p2, p1]);
    // Browse away and back to p2 (locks cursorId to sig_2), then ACK p2.
    s = browseCursor(s, 1);
    expect(currentOf(s)?.signalId).toBe("sig_1");
    s = browseCursor(s, -1);
    expect(currentOf(s)?.signalId).toBe("sig_2");
    s = receivePage(s, { ...p2, state: "acked" });
    expect(currentOf(s)?.signalId).toBe("sig_2");
    expect(currentOf(s)?.state).toBe("acked");

    // Sending a new notification must jump straight to sig_3 instead of staying on acked sig_2.
    s = receivePage(s, p3);
    expect(currentOf(s)?.signalId).toBe("sig_3");
    expect(currentOf(s)?.state).toBe("ringing");
  });

  it("keeps the browsed page when another page changes state or a duplicate signal arrives", () => {
    const p1: PagerPage = { ...pg("sig_1", "2026-12-02T10:00:00.000Z"), code: "404" };
    const p2: PagerPage = { ...pg("sig_2", "2026-12-02T10:00:01.000Z"), code: "911" };

    let s = receiveInit(initialPagerState(), [p2, p1]);
    s = browseCursor(s, 1); // viewing sig_1
    expect(currentOf(s)?.signalId).toBe("sig_1");

    // State update on sig_2 and duplicate/reordered signal for sig_2 do not hijack focus.
    s = receivePage(s, { ...p2, state: "acked" });
    expect(currentOf(s)?.signalId).toBe("sig_1");
    s = receivePage(s, p2);
    expect(currentOf(s)?.signalId).toBe("sig_1");
  });

  it("preserves newest-pending default on initial load and focuses newly arrived ringing pages on reconnect", () => {
    const p1: PagerPage = { ...pg("sig_1", "2026-12-02T10:00:00.000Z"), code: "404", state: "ringing" };
    const p2: PagerPage = { ...pg("sig_2", "2026-12-02T10:00:01.000Z"), code: "911", state: "acked" };
    const p3: PagerPage = { ...pg("sig_3", "2026-12-02T10:00:02.000Z"), code: "200", state: "ringing" };

    // First init after reload keeps newest pending (sig_2, even though acked).
    let s = receiveInit(initialPagerState(), [p2, p1]);
    expect(currentOf(s)?.signalId).toBe("sig_2");

    // Browsing to sig_1 survives a reconnect init with no new pages.
    s = browseCursor(s, 1);
    expect(currentOf(s)?.signalId).toBe("sig_1");
    s = receiveInit(s, [p2, p1]);
    expect(currentOf(s)?.signalId).toBe("sig_1");

    // Reconnect init carrying a brand-new ringing page focuses it immediately.
    s = receiveInit(s, [p3, p2, p1]);
    expect(currentOf(s)?.signalId).toBe("sig_3");
  });

  it("keeps the newer arrival first when two pages share the exact same receivedAt millisecond", () => {
    const sameTs = "2026-12-02T10:00:00.000Z";
    const p1: PagerPage = { ...pg("sig_1", sameTs), code: "911", text: "FIRST" };
    const p2: PagerPage = { ...pg("sig_2", sameTs), code: "404", text: "SECOND" };

    let s = receiveInit(initialPagerState(), []);
    s = receivePage(s, p1);
    s = receivePage(s, p2);
    expect(pendingPages(s.pages).map((p) => p.signalId)).toEqual(["sig_2", "sig_1"]);
    expect(currentOf(s)?.signalId).toBe("sig_2");
  });
});
