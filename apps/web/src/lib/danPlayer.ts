import motion from "../../public/assets/v3/motion.json";

export type DanAction = keyof typeof motion.animations;
export type DanResult = "drop" | "held" | "continue" | "retry" | "blocked404" | "page200" | "emergency911";
export type DanFrame = { file: string; index: number; action: DanAction | "idle" };
export type DanCall = { id: string; source: "live" | "script"; label: string };
export type DanStage = {
  frame: DanFrame;
  phase: "idle" | "ambient" | "answering" | "waiting" | "result" | "fault" | "preview";
  call?: DanCall;
};
export const idleStage: DanStage = { phase: "idle", frame: { file: motion.sharedIdle, index: 0, action: "idle" } };

function pose(action: DanAction): DanFrame {
  const spec = motion.animations[action];
  return { file: spec.asset, index: spec.keyFrame, action };
}

type Request = {
  call: DanCall;
  pickedUp?: boolean;
  result?: { action: DanResult; hold: boolean; started?: (value: boolean) => void };
};

/** Dispatch only visual work. Page creation, delivery and ACK are owned by the server. */
export function createDanPlayer(
  draw: (stage: DanStage) => void,
  reduced: () => boolean,
  profile: "shared" | "desktop" = "shared",
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Request | undefined;
  let phase: DanStage["phase"] = "idle";
  let fault: "lost" | "stale" | undefined;
  const queue: Request[] = [];
  // Bound replay deduplication to a much larger window than the retained signal log.
  const seen = new Set<string>();
  const ambient = profile === "desktop"
    ? { coffeeMs: 7200, wiggleMs: 12500, reclineMs: 18000, reclineRepeatMs: 4200, sleepMs: 38000 }
    : motion.ambient;
  let ambientEnabled = false;
  let idleSince = 0;
  let nextRecline = ambient.reclineMs;

  function cancelTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function startIdle() {
    cancelTimer();
    idleSince = Date.now();
    nextRecline = ambient.reclineMs;
    show("idle", idleStage.frame);
    scheduleIdle("coffee", ambient.coffeeMs);
  }

  function scheduleIdle(action: "coffee" | "wiggle" | "recline" | "sleep", deadline: number) {
    if (!ambientEnabled || reduced() || active || fault) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (reduced()) return startIdle();
      if (action === "sleep" || Date.now() - idleSince >= ambient.sleepMs) {
        if (profile === "desktop") play("sleep", "ambient", () => {}, true);
        else show("ambient", pose("sleep"));
        return;
      }
      play(action, "ambient", () => {
        if (action === "coffee") {
          show("idle", idleStage.frame);
          scheduleIdle("wiggle", ambient.wiggleMs);
        } else if (action === "wiggle") {
          show("idle", idleStage.frame);
          scheduleIdle("recline", nextRecline);
        } else {
          show("ambient", pose("recline"));
          const elapsed = Date.now() - idleSince - ambient.reclineMs;
          nextRecline = ambient.reclineMs + (Math.floor(elapsed / ambient.reclineRepeatMs) + 1) * ambient.reclineRepeatMs;
          if (nextRecline < ambient.sleepMs) scheduleIdle("recline", nextRecline);
          else scheduleIdle("sleep", ambient.sleepMs);
        }
      });
    }, Math.max(0, idleSince + deadline - Date.now()));
  }

  function show(nextPhase: DanStage["phase"], frame: DanFrame, call?: DanCall) {
    phase = nextPhase;
    draw({ phase, frame, call });
  }

  function play(action: DanAction, nextPhase: DanStage["phase"], done: () => void, hold = false) {
    const spec = motion.animations[action];
    const call = active?.call;
    const staticPose = reduced();
    // Answer frames 1–4 have identical pixels. Hold the handset for their
    // combined duration before the lowering motion in waiting frame 0.
    const answering = nextPhase === "answering";
    const last = spec.frameDurationMs.length - 1;
    let index = staticPose ? spec.keyFrame : answering || nextPhase === "result" ? 1 : 0;
    function step() {
      show(nextPhase, { file: spec.asset, index, action }, call);
      if (hold && index === spec.keyFrame) return;
      const duration = staticPose ? 360 : answering
        ? spec.frameDurationMs.slice(1).reduce((total, ms) => total + ms, 0)
        : spec.frameDurationMs[index];
      timer = setTimeout(() => {
        timer = undefined;
        if (staticPose || answering || index === last) done();
        else {
          index++;
          step();
        }
      }, duration);
    }
    step();
  }

  function advance() {
    active = queue.shift();
    if (!active) {
      if (fault) showFault(fault);
      else startIdle();
      return;
    }
    const request = active;
    if (request.pickedUp) waitForResult(request);
    else play("answer", "answering", () => {
      request.pickedUp = true;
      waitForResult(request);
    });
  }

  function showFault(action: "lost" | "stale") {
    const rest = pose(action);
    show("fault", rest);
    if (profile !== "desktop" || !ambientEnabled || reduced()) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (reduced()) return;
      show("fault", { ...rest, index: rest.index + 1 });
      timer = setTimeout(() => showFault(action), 220);
    }, 14500);
  }

  function waitForResult(request: Request) {
    // The last waiting cel already matches the cheek-in-hand key pose.
    play("waiting", "waiting", () => {
      if (request.result) finish(request);
    });
  }

  function finish(request: Request) {
    const result = request.result!;
    play(result.action, "result", advance, result.hold);
    result.started?.(true);
    result.started = undefined;
  }

  function interrupt() {
    cancelTimer();
    const request = active;
    active = undefined;
    return request;
  }

  function reset() {
    interrupt()?.result?.started?.(false);
    for (const request of queue.splice(0)) request.result?.started?.(false);
    advance();
  }

  function remember(id: string) {
    seen.add(id);
    if (seen.size > 512) seen.delete(seen.values().next().value!);
  }

  return {
    begin(call: DanCall, action?: DanResult) {
      if (fault === "lost" || seen.has(call.id)) return;
      remember(call.id);
      const request: Request = { call, result: action ? { action, hold: false } : undefined };
      if (action === "emergency911") {
        const previousPhase = phase;
        const previous = interrupt();
        if (previous && previousPhase !== "result") queue.unshift(previous);
        active = request;
        finish(request);
        return;
      }
      // Live inputs take the next unoccupied slot ahead of scripted background.
      const scriptIndex = queue.findIndex((item) => item.call.source === "script");
      if (call.source === "live" && scriptIndex >= 0) queue.splice(scriptIndex, 0, request);
      else queue.push(request);
      if (!active) {
        interrupt();
        advance();
      }
    },
    resolve(id: string, action: DanResult, hold = false): Promise<boolean> {
      const request = active?.call.id === id ? active : queue.find((item) => item.call.id === id);
      if (!request || request.result) return Promise.resolve(false);
      return new Promise((started) => {
        request.result = { action, hold, started };
        if (request === active && phase === "waiting" && timer === undefined) finish(request);
      });
    },
    dismiss(id: string) {
      remember(id);
      const index = queue.findIndex((item) => item.call.id === id);
      if (index >= 0) queue.splice(index, 1)[0].result?.started?.(false);
      if (active?.call.id !== id) return;
      interrupt()?.result?.started?.(false);
      advance();
    },
    preview(action: DanAction) {
      if (active || fault) return;
      interrupt();
      play(action, "preview", advance);
    },
    stopPreview() {
      if (phase !== "preview") return;
      interrupt();
      advance();
    },
    setFault(next: typeof fault) {
      if (next === fault) return;
      fault = next;
      if (fault) reset();
      else if (!active) {
        interrupt();
        advance();
      }
    },
    setAmbientEnabled(enabled: boolean) {
      if (enabled === ambientEnabled) return;
      ambientEnabled = enabled;
      if (profile === "desktop" && phase === "fault" && fault) {
        cancelTimer();
        showFault(fault);
      }
      if (phase === "idle" || phase === "ambient") startIdle();
    },
    activity() {
      if (phase === "idle" || phase === "ambient") startIdle();
    },
    reset,
    stop() {
      ambientEnabled = false;
      interrupt()?.result?.started?.(false);
      for (const request of queue.splice(0)) request.result?.started?.(false);
    },
  };
}
