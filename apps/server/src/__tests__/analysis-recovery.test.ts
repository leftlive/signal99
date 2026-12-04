import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { configureQueue, enqueue, readQueuedSignal, recoverAnalysis } from "../analysis-queue.js";
import { pending } from "../triage.js";
import type { SignalRecord } from "../store.js";

vi.mock("../triage.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../triage.js")>(),
  effectiveMode: () => "kiro",
}));

it("admits fresh events while exhausted jobs wait and resumes only the selected client within capacity", async () => {
  vi.useFakeTimers();
  const directory = mkdtempSync(join(tmpdir(), "s99-queue-"));
  try {
    const file = join(directory, "analysis.json");
    const signal = (id: string, triage = pending("Kiro unavailable · retry available")): SignalRecord => ({
      id, channelId: "duty", source: "test", sender: null, content: id,
      receivedAt: new Date().toISOString(), triage,
    });
    const job = (id: string, client: "kiro" | "codex") => ({
      signal: signal(id), client, directive: "intent", active: true, attempts: 3, next: 0,
    });
    writeFileSync(file, JSON.stringify({
      completed: [],
      jobs: [...Array.from({ length: 24 }, (_, index) => job("kiro-" + index, "kiro")), job("codex", "codex")],
    }));
    configureQueue(file);
    expect(enqueue(signal("fresh", pending()), "intent", true)).toBe(true);
    await recoverAnalysis();
    const state = JSON.parse(readFileSync(file, "utf8")) as { jobs: Array<{ attempts: number; recovered?: true }> };
    expect(state.jobs.filter((entry) => entry.attempts === 0)).toHaveLength(24);
    expect(state.jobs.filter((entry) => entry.recovered)).toHaveLength(23);
    expect(readQueuedSignal("duty", "codex")?.triage.reason).toContain("client changed");
    expect(readQueuedSignal("duty", "kiro-0")?.triage.reason).toContain("Client recovered");
  } finally {
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});
