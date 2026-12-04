import { describe, expect, it } from "vitest";
import { nextHealth } from "../health";
import { triageBadge } from "../../components/Header";

const ok = { mode: "kiro", ai: { configured: true, lastOutcome: "ok" } };
const fb = { mode: "pending", ai: { configured: true, lastOutcome: "unavailable", lastError: "http" } };

describe("live health from SSE (REQ-107)", () => {
  it("success → unavailable → recovery while the stream stays open", () => {
    let h = nextHealth(null, { health: ok });
    expect(triageBadge(h, "kiro")).toBe("KIRO READY");
    h = nextHealth(h, { health: fb }); // a heartbeat or signal after a failed model call
    expect(triageBadge(h, "kiro")).toBe("KIRO UNAVAILABLE");
    h = nextHealth(h, { health: ok }); // next successful call
    expect(triageBadge(h, "kiro")).toBe("KIRO READY");
  });
  it("events without (or with malformed) health keep the last value", () => {
    expect(nextHealth(ok, {})).toBe(ok);
    expect(nextHealth(ok, { health: { mode: "weird" } })).toBe(ok);
    expect(nextHealth(ok, { health: "kiro" })).toBe(ok);
  });
});
