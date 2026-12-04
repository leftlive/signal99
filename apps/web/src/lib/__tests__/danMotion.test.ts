import { afterEach, describe, expect, it, vi } from "vitest";
import { createDanPlayer, stageCaption, type DanStage } from "../danMotion";

function fixture(reduced = false, profile: "shared" | "desktop" = "shared") {
  vi.useFakeTimers();
  const frames: DanStage[] = [];
  const player = createDanPlayer((stage) => frames.push(stage), () => reduced, profile);
  const current = () => frames.at(-1);
  const phases = (id: string) => frames.filter((stage) => stage.call?.id === id)
    .map((stage) => stage.phase).filter((phase, i, list) => i === 0 || list[i - 1] !== phase);
  const call = (id: string) => ({ id, source: "live" as const, label: "KIRO" });
  return { player, current, phases, call, frames };
}

afterEach(() => vi.useRealTimers());

describe("Dan's call playback", () => {
  it("holds the same call until its own decision, then runs the next call", async () => {
    const { player, current, phases, call } = fixture();
    player.begin(call("first"));
    player.begin(call("second"), "held");
    expect(current()?.phase).toBe("answering");
    await vi.advanceTimersByTimeAsync(5000);
    expect(current()?.frame.action).toBe("waiting");
    expect(current()?.call?.id).toBe("first");
    expect(stageCaption(current()!)).toBe("Replaying a completed decision · KIRO");
    expect(phases("second")).toEqual([]);
    await expect(player.resolve("wrong", "drop")).resolves.toBe(false);
    await expect(player.resolve("first", "continue")).resolves.toBe(true);
    expect(current()?.frame.action).toBe("continue");
    await vi.advanceTimersByTimeAsync(6000);
    expect(phases("first")).toEqual(["answering", "waiting", "result"]);
    expect(phases("second")).toEqual(["answering", "waiting", "result"]);
    expect(current()?.phase).toBe("idle");
  });

  it("plays the waiting cels once and keeps the cheek-in-hand key pose for reduced motion", async () => {
    for (const reduced of [false, true]) {
      const { player, frames, current, call } = fixture(reduced);
      player.begin(call("open"));
      await vi.advanceTimersByTimeAsync(2400);
      const indices = frames.filter((stage) => stage.phase === "waiting").map(({ frame }) => frame.index);
      expect(indices).toEqual(reduced ? [2] : [0, 1, 2, 3, 4]);
      expect(current()?.frame).toMatchObject({ action: "waiting", index: reduced ? 2 : 4 });
      player.reset();
    }
  });

  it("holds the handset once and starts the same ID's result on the first active cel", async () => {
    const { player, frames, call } = fixture();
    player.begin(call("result"), "page200");
    await vi.advanceTimersByTimeAsync(1140);
    expect(frames.map(({ frame }) => [frame.action, frame.index])).toEqual([
      ["answer", 1], ["waiting", 0], ["waiting", 1], ["waiting", 2],
      ["waiting", 3], ["waiting", 4], ["page200", 1],
    ]);
    expect(frames.every(({ call }) => call?.id === "result")).toBe(true);
  });

  it("reaches the idle thresholds, keeps sleep static, and wakes immediately for 911", async () => {
    const { player, current, frames, call } = fixture();
    player.setAmbientEnabled(true);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(current()?.frame.action).toBe("idle");
    await vi.advanceTimersByTimeAsync(1);
    expect(current()?.frame.action).toBe("coffee");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(current()?.frame.action).toBe("wiggle");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(current()?.frame.action).toBe("recline");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(current()).toMatchObject({ phase: "ambient", frame: { action: "sleep", index: 2 } });
    expect(stageCaption(current()!)).toBe("");
    const count = frames.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(frames).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
    player.begin(call("911"), "emergency911");
    expect(current()).toMatchObject({ phase: "result", frame: { action: "emergency911", index: 1 } });
    player.dismiss("911");
    expect(current()?.frame.action).toBe("idle");
  });

  it("resets ambient time on activity, hides ambient work and separates faults from sleep", async () => {
    const { player, current, call, phases } = fixture();
    player.setAmbientEnabled(true);
    await vi.advanceTimersByTimeAsync(180_000);
    player.activity();
    expect(current()?.frame.action).toBe("idle");
    await vi.advanceTimersByTimeAsync(19_999);
    expect(current()?.frame.action).toBe("idle");
    player.setAmbientEnabled(false);
    expect(vi.getTimerCount()).toBe(0);
    player.setAmbientEnabled(true);
    player.begin(call("during"), "page200");
    player.setFault("stale");
    expect(stageCaption(current()!)).toBe("OP STALE");
    await vi.advanceTimersByTimeAsync(180_000);
    expect(current()?.phase).toBe("fault");
    expect(phases("during")).toEqual(["answering"]);
    player.setFault(undefined);
    expect(current()?.frame.action).toBe("idle");
    player.dismiss("late");
    player.begin(call("late"), "page200");
    expect(phases("late")).toEqual([]);
    player.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not schedule idle motion with reduced motion", async () => {
    const { player, current } = fixture(true);
    player.setAmbientEnabled(true);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(current()?.frame.action).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives the desktop a faster idle cycle and plays the descent into sleep", async () => {
    const { player, frames, current, call } = fixture(false, "desktop");
    player.setAmbientEnabled(true);
    await vi.advanceTimersByTimeAsync(7_400);
    expect(current()?.frame).toMatchObject({ action: "coffee", index: 1 });
    await vi.advanceTimersByTimeAsync(31_600);
    const reclines = frames.filter(({ frame }) => frame.action === "recline" && frame.index === 2);
    expect(reclines.length).toBeGreaterThan(3);
    expect(frames.filter(({ frame }) => frame.action === "sleep").map(({ frame }) => frame.index)).toEqual([0, 1, 2]);
    expect(vi.getTimerCount()).toBe(0);
    player.begin(call("incoming"), "page200");
    expect(current()?.phase).toBe("answering");
  });

  it("holds the desktop link fault through its pulse, then restarts online idle", async () => {
    const { player, current, frames } = fixture(false, "desktop");
    player.setAmbientEnabled(true);
    player.setFault("lost");
    await vi.advanceTimersByTimeAsync(14_500);
    expect(current()).toMatchObject({ phase: "fault", frame: { action: "lost", index: 3 } });
    player.setAmbientEnabled(false); // Reduce Motion was enabled while pulsing.
    expect(current()?.frame.index).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
    player.setAmbientEnabled(true);
    player.setFault(undefined);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(current()?.frame.action).toBe("coffee");
    expect(frames.filter(({ phase }) => phase === "fault").every(({ frame }) => frame.action === "lost")).toBe(true);
  });

  it("preempts for 911, cancels by ID on ACK and keeps unrelated queued work", async () => {
    const { player, current, phases, call } = fixture();
    player.begin(call("ordinary"), "page200");
    await vi.advanceTimersByTimeAsync(600);
    player.begin(call("drop"), "drop");
    player.begin(call("urgent"), "emergency911");
    expect(current()).toMatchObject({ phase: "result", call: { id: "urgent" } });
    player.dismiss("ordinary");
    expect(current()?.call?.id).toBe("urgent");
    player.dismiss("urgent");
    await vi.advanceTimersByTimeAsync(5000);
    player.begin(call("urgent"), "emergency911"); // delayed duplicate stream delivery
    expect(phases("urgent")).toEqual(["result"]);
    expect(phases("ordinary")).toEqual(["answering", "waiting"]);
    expect(phases("drop")).toEqual(["answering", "waiting", "result"]);
    expect(current()?.phase).toBe("idle");
  });

  it("clears pending results across lost link and scene reset, including reduced motion", async () => {
    const { player, current, call, phases } = fixture(true);
    player.begin(call("ordinary"), "drop");
    expect(current()?.frame).toMatchObject({ action: "answer", index: 2 });
    player.setFault("lost");
    expect(current()).toMatchObject({ phase: "fault", frame: { action: "lost" } });
    player.begin(call("offline"), "emergency911");
    player.setFault(undefined);
    await vi.advanceTimersByTimeAsync(5000);
    expect(phases("ordinary")).toEqual(["answering"]);
    expect(phases("offline")).toEqual([]);
    player.begin({ ...call("script"), source: "script" });
    const beforeReset = player.resolve("script", "held");
    player.reset();
    await expect(beforeReset).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(current()?.phase).toBe("idle");
  });
});
