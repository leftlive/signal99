import { describe, expect, it } from "vitest";
import { nextHealth } from "../health";
import { triageBadge } from "../../components/Header";

const ok = { mode: "llm", ai: { configured: true, lastOutcome: "ok" } };
const fb = { mode: "local-fallback", ai: { configured: true, lastOutcome: "fallback", lastError: "http" } };

describe("live health from SSE (REQ-107)", () => {
  it("success → fallback → recovery while the stream stays open", () => {
    let h = nextHealth(null, { health: ok });
    expect(triageBadge(h, "llm")).toBe("AI");
    h = nextHealth(h, { health: fb }); // a heartbeat or signal after a failed model call
    expect(triageBadge(h, "llm")).toBe("AI ERR");
    h = nextHealth(h, { health: ok }); // next successful call
    expect(triageBadge(h, "llm")).toBe("AI");
  });
  it("events without (or with malformed) health keep the last value", () => {
    expect(nextHealth(ok, {})).toBe(ok);
    expect(nextHealth(ok, { health: { mode: "weird" } })).toBe(ok);
    expect(nextHealth(ok, { health: "llm" })).toBe(ok);
  });
});
