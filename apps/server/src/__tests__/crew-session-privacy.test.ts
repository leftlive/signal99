import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { configureQueue, enqueue, readQueuedSignal, retryJob } from "../analysis-queue.js";
import { crewWaitText } from "../crew-session-signal.js";
import { pending } from "../triage.js";

const received = vi.hoisted(() => ({ input: [] as string[] }));
vi.mock("../triage.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../triage.js")>(),
  triageInbound: async (_rules: string, _active: boolean, content: string) => {
    received.input.push(content);
    return { decision: "PENDING", urgency_code: "", pager_text: "", reason: "Kiro unavailable", mode: "pending" };
  },
}));

it("keeps bounded retry context in memory briefly and then retries with the saved wait status", async () => {
  vi.useFakeTimers();
  const dir = mkdtempSync(join(tmpdir(), "s99-crew-context-"));
  const file = join(dir, "analysis.json");
  const marker = "SYNTHETICPREVIEWMARKER";
  try {
    configureQueue(file);
    expect(enqueue({
      id: "wait", channelId: "crew", source: "crew-session", sender: "crew:session-watch", crewWatch: true,
      content: crewWaitText.question, receivedAt: new Date().toISOString(), triage: pending(),
    }, "rules", true, marker)).toBe(true);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(received.input).toEqual([marker, marker, marker]);
    expect(readFileSync(file, "utf8")).not.toContain(marker);
    expect(JSON.stringify(readQueuedSignal("crew", "wait"))).not.toContain(marker);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(retryJob("crew", "wait")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(received.input.at(-1)).toBe(crewWaitText.question);
  } finally {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
