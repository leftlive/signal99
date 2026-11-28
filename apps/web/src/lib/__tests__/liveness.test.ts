import { describe, expect, it } from "vitest";
import { alarmStateOf, alarmStep, computeStandby, standbyLines, type ServerLiveness } from "../liveness";

const T0 = Date.parse("2026-11-28T10:00:00Z");
const live = (opAgoSec: number | null, workerAgoSec: number | null = null): ServerLiveness => ({
  serverNow: new Date(T0).toISOString(),
  operator: opAgoSec === null ? null : { instance: "op-1", lastSeenAt: new Date(T0 - opAgoSec * 1000).toISOString() },
  lastWorker: workerAgoSec === null ? null : { agent: "signal99-worker", at: new Date(T0 - workerAgoSec * 1000).toISOString() },
  pending: 2,
});
// Local clock deliberately skewed by +5 min: only elapsed local time matters.
const L = T0 + 300_000;

describe("computeStandby (REQ-96–98)", () => {
  it("link ok + fresh operator", () => {
    const s = computeStandby(true, L, live(10), L, L, 2);
    expect(s).toMatchObject({ link: "ok", op: "fresh", opAgeSec: 10, pending: 2 });
    expect(standbyLines(s)[1]).toBe("LINK OK - OP 10S - PENDING 2");
  });

  it("operator goes stale while the link stays ok", () => {
    const s = computeStandby(true, L + 40_000, live(10), L, L + 40_000, 1);
    expect(s).toMatchObject({ link: "ok", op: "stale", opAgeSec: 50 });
    expect(standbyLines(s)[1]).toBe("LINK OK - OP STALE - PENDING 1");
  });

  it("no operator ever seen", () => {
    expect(standbyLines(computeStandby(true, L, live(null), L, L, 0))[1]).toBe("LINK OK - OP NONE - PENDING 0");
  });

  it("link lost: SSE closed, or silent for >40 s; operator is unknown, never stale", () => {
    const closed = computeStandby(false, L, live(10), L, L, 3);
    expect(closed).toMatchObject({ link: "lost", op: "unknown" });
    expect(standbyLines(closed)[1]).toBe("LINK LOST - OP ? - PENDING 3");
    expect(computeStandby(true, L, live(10), L, L + 41_000, 0).link).toBe("lost");
    expect(computeStandby(true, null, null, null, L, 0).link).toBe("lost");
  });

  it("worker events are shown apart and never make the operator fresh", () => {
    const s = computeStandby(true, L, live(120, 5), L, L, 0);
    expect(s.op).toBe("stale");
    expect(standbyLines(s)[2]).toBe("WRK 5S");
    const noOp = computeStandby(true, L, live(null, 5), L, L, 0);
    expect(noOp.op).toBe("none");
  });

  it("lines are uppercase ASCII", () => {
    for (const l of standbyLines(computeStandby(true, L, live(4000, 7200), L, L, 12))) expect(l).toMatch(/^[A-Z0-9 \-/:().]+$/);
  });
});

describe("alarm (REQ-99)", () => {
  it("beeps once on entering a bad state, not while it persists, re-arms after ok", () => {
    let st = alarmStep("ok", "linkLost");
    expect(st.beep).toBe(true);
    st = alarmStep(st.state, "linkLost");
    expect(st.beep).toBe(false);
    st = alarmStep(st.state, "opStale"); // a different bad state is a new event
    expect(st.beep).toBe(true);
    st = alarmStep(st.state, "ok");
    expect(st.beep).toBe(false);
    expect(alarmStep(st.state, "opStale").beep).toBe(true);
  });

  it("OP NONE does not alarm; lost link outranks stale", () => {
    expect(alarmStateOf(computeStandby(true, L, live(null), L, L, 0))).toBe("ok");
    expect(alarmStateOf(computeStandby(false, L, live(999), L, L, 0))).toBe("linkLost");
  });
});
