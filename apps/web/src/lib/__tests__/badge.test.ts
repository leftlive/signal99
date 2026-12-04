import { expect, it } from "vitest";
import { triageBadge } from "../../components/Header";

it("distinguishes verified Kiro responses, offline Kiro and unverified configuration", () => {
  expect(triageBadge({ mode: "kiro", ai: { configured: true, lastOutcome: "ok" } }, "")).toBe("KIRO READY");
  expect(triageBadge({ mode: "pending", ai: { configured: true, lastOutcome: "unavailable" } }, "")).toBe("KIRO UNAVAILABLE");
  expect(triageBadge({ mode: "pending", ai: { configured: true, lastOutcome: "none" } }, "")).toBe("KIRO UNVERIFIED");
  expect(triageBadge({ mode: "pending", ai: { configured: false, lastOutcome: "none" } }, "")).toBe("KIRO UNAVAILABLE");
});
