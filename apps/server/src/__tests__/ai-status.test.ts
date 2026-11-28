// Spec 05 REQ-107: honest AI/RULE status. Model is mocked; no network, no key value anywhere.
import { afterEach, describe, expect, it } from "vitest";
import { _resetAiStatus, _setGemini, aiStatus, effectiveMode, triage } from "../triage.js";

afterEach(() => {
  delete process.env.GEMINI_API_KEY;
  _setGemini(null);
  _resetAiStatus();
});

describe("aiStatus", () => {
  it("no key: RULE, none", async () => {
    await triage("d", "Stripe 504 on prod");
    expect(aiStatus()).toEqual({ configured: false, lastOutcome: "none" });
    expect(effectiveMode()).toBe("local-fallback");
  });

  it("key + working model: AI", async () => {
    process.env.GEMINI_API_KEY = "test-key-not-real";
    _setGemini(async () => ({ decision: "PASS", urgency_code: "911", pager_text: "X", reason: "r" }));
    const r = await triage("d", "Stripe 504 on prod");
    expect(r.mode).toBe("llm");
    expect(aiStatus()).toEqual({ configured: true, lastOutcome: "ok" });
    expect(effectiveMode()).toBe("llm");
    expect(JSON.stringify(aiStatus())).not.toContain("test-key");
  });

  it("key + failing model: falls back and says so", async () => {
    process.env.GEMINI_API_KEY = "test-key-not-real";
    _setGemini(async () => {
      throw new Error("Gemini HTTP 403");
    });
    const r = await triage("d", "Stripe 504 on prod");
    expect(r.mode).toBe("local-fallback");
    expect(aiStatus()).toEqual({ configured: true, lastOutcome: "fallback", lastError: "http" });
    expect(effectiveMode()).toBe("local-fallback");
  });
});
