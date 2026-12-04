import { afterEach, describe, expect, it, vi } from "vitest";
import { KiroError } from "../kiro-acp.js";
import { _resetAiStatus, _setKiroPrompt, aiStatus, triage } from "../triage.js";

afterEach(() => { _setKiroPrompt(null); _resetAiStatus(); vi.unstubAllEnvs(); });

describe("Kiro analysis status", () => {
  it("remains pending without Kiro even when the retired environment is set", async () => {
    vi.stubEnv("SIGNAL99_KIRO_BIN", "/no-such/signal99-kiro-cli");
    vi.stubEnv("GEMINI_API_KEY", "obsolete-test-value");
    expect(await triage("d", "Production outage")).toMatchObject({ decision: "PENDING", reason: "Kiro unavailable" });
    expect(aiStatus()).toMatchObject({ configured: false, lastOutcome: "unavailable", lastError: "offline" });
  });

  it.each(["timeout", "offline", "model_unavailable"] as const)("reports %s without a decision", async (kind) => {
    _setKiroPrompt(async () => { throw new KiroError(kind); });
    expect(await triage("d", "Production outage")).toMatchObject({ decision: "PENDING" });
    expect(aiStatus().lastError).toBe(kind);
  });

  it("accepts one JSON code fence from the ACP stream without loosening its schema", async () => {
    const json = '{"decision":"DROP","urgency_code":"001","pager_text":"","reason":"test response"}';
    _setKiroPrompt(async () => '```json\n' + json + '\n```');
    expect(await triage("d", "test")).toMatchObject({ decision: "DROP", mode: "kiro" });
    _setKiroPrompt(async () => 'text before\n```json\n' + json + '\n```');
    expect(await triage("d", "test")).toMatchObject({ decision: "PENDING" });
  });

  it.each([
    "not JSON", '{"decision":"PASS","urgency_code":"999","pager_text":"TEST","reason":"test"}',
    '{"decision":"PASS","urgency_code":"911","pager_text":"test","reason":"test"}',
    '{"decision":"PASS","urgency_code":"911","pager_text":"","reason":"test"}',
    '{"decision":"DROP","urgency_code":"001","pager_text":"TEST","reason":"test"}',
    '{"decision":"PASS","urgency_code":"911","pager_text":"TEST","reason":"test","command":"forbidden"}',
  ])("keeps invalid results pending and recovers on the next valid answer", async (value) => {
    _setKiroPrompt(async () => value);
    expect(await triage("d", "test")).toMatchObject({ decision: "PENDING", reason: "Kiro reply failed validation" });
    _setKiroPrompt(async () => '{"decision":"PASS","urgency_code":"911","pager_text":"TEST","reason":"test"}');
    expect(await triage("d", "test")).toMatchObject({ decision: "PASS", mode: "kiro" });
    expect(aiStatus().lastOutcome).toBe("ok");
  });
});
