// A late PASS must not ring for a Crew session that stopped waiting while triage ran.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { configureQueue, enqueue, readQueuedSignal, setPageGate, WAIT_ENDED_NOTE } from "../analysis-queue.js";
import { getPage } from "../pages.js";
import { pending } from "../triage.js";
import type { SignalRecord } from "../store.js";

const verdict = vi.hoisted(() => ({ release: [] as Array<() => void> }));
vi.mock("../triage.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../triage.js")>(),
  effectiveMode: () => "kiro",
  selectedTriageClient: () => "kiro",
  triageInbound: () => new Promise((resolve) => verdict.release.push(() => resolve({
    decision: "PASS", urgency_code: "404", pager_text: "CREW SESSION NEEDS DECISION", reason: "Needs a decision", mode: "kiro",
  }))),
}));

it("records a late PASS without paging when the gate says the wait ended, and pages when it is still open", async () => {
  const directory = mkdtempSync(join(tmpdir(), "s99-gate-"));
  try {
    configureQueue(join(directory, "analysis.json"));
    const open = new Set<string>(["still-waiting"]);
    setPageGate((signal) => signal.source !== "crew-session" || open.has(signal.id));
    const signal = (id: string): SignalRecord => ({
      id, channelId: "gate", source: "crew-session", sender: "crew:session-watch", content: id, crewWatch: true,
      receivedAt: new Date().toISOString(), triage: pending(),
    });
    expect(enqueue(signal("ended"), "intent", true)).toBe(true);
    expect(enqueue(signal("still-waiting"), "intent", true)).toBe(true);
    await vi.waitFor(() => expect(verdict.release).toHaveLength(2));
    for (const release of verdict.release) release();
    await vi.waitFor(() => {
      expect(readQueuedSignal("gate", "ended")?.triage.decision).toBe("PASS");
      expect(readQueuedSignal("gate", "still-waiting")?.triage.decision).toBe("PASS");
    });
    expect(readQueuedSignal("gate", "ended")?.triage.reason).toBe("Crew session passed shift rules." + WAIT_ENDED_NOTE);
    expect(getPage("gate", "ended")).toBeUndefined();
    expect(getPage("gate", "still-waiting")?.state).toBe("ringing");
  } finally {
    setPageGate(() => true);
    rmSync(directory, { recursive: true, force: true });
  }
});
