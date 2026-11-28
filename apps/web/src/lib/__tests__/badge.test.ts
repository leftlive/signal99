import { describe, expect, it } from "vitest";
import { triageBadge } from "../../components/Header";

describe("triageBadge (REQ-107)", () => {
  it("follows /api/health", () => {
    expect(triageBadge({ mode: "local-fallback", ai: { configured: false, lastOutcome: "none" } }, "llm")).toBe("RULE");
    expect(triageBadge({ mode: "llm", ai: { configured: true, lastOutcome: "ok" } }, "local-fallback")).toBe("AI");
    expect(triageBadge({ mode: "llm", ai: { configured: true, lastOutcome: "none" } }, "llm")).toBe("AI");
    expect(triageBadge({ mode: "llm", ai: { configured: true, lastOutcome: "fallback" } }, "llm")).toBe("AI ERR");
  });
  it("falls back to the SSE mode only before health has loaded", () => {
    expect(triageBadge(null, "local-fallback")).toBe("RULE");
    expect(triageBadge(null, "llm")).toBe("AI");
  });
});
