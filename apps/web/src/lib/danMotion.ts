import motion from "../../public/assets/v3/motion.json";

export const asset = (name: string) => `/assets/v3/${name}`;
export type DanAction = keyof typeof motion.animations;
export type DanFrame = { file: string; index: number; action: DanAction | "idle" };
export const idleFrame: DanFrame = { file: motion.sharedIdle, index: 0, action: "idle" };
export const actions = Object.keys(motion.animations) as DanAction[];

export function startDan(draw: (frame: DanFrame) => void) {
  const preload = [motion.board.asset, ...actions.map((action) => motion.animations[action].asset)].map((file) => {
    const image = new Image();
    image.src = asset(file);
    return image;
  });
  const queue: DanAction[] = [];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let timer: ReturnType<typeof setTimeout>;
  let active: DanAction | undefined;
  let fault: "lost" | "stale" | undefined;
  let lastStart = -Infinity;
  let idleAction: DanAction = "coffee";

  function next() {
    clearTimeout(timer);
    if (fault) return play(fault);
    if (queue.length) {
      timer = setTimeout(() => {
        lastStart = performance.now();
        play(queue.shift()!);
      }, Math.max(0, motion.playback.minimumNonUrgentStartGapMs - (performance.now() - lastStart)));
      return;
    }
    draw(idleFrame);
    if (!document.hidden && !reduced.matches) {
      timer = setTimeout(() => {
        play(idleAction);
        idleAction = idleAction === "coffee" ? "wiggle" : "coffee";
      }, 4800);
    }
  }

  function play(action: DanAction, preview = false) {
    clearTimeout(timer);
    const spec = motion.animations[action];
    const hold = "holdKeyFrameWhileActive" in spec && action === fault && !preview;
    active = action;
    let index = reduced.matches ? spec.keyFrame : 0;
    function frame() {
      draw({ file: spec.asset, index, action });
      if (hold && index === spec.keyFrame) return;
      const duration = reduced.matches ? 650 : spec.frameDurationMs[index];
      index++;
      timer = setTimeout(() => {
        if (reduced.matches || index >= spec.frameDurationMs.length) {
          active = undefined;
          next();
        } else frame();
      }, duration);
    }
    frame();
  }

  function visibility() {
    if (!active) next();
    else if (document.hidden && (active === "coffee" || active === "wiggle")) {
      active = undefined;
      next();
    }
  }

  document.addEventListener("visibilitychange", visibility);
  next();
  return {
    animate(action: DanAction) {
      if (action === motion.playback.interruptingAction) return play(action);
      if (!queue.includes(action)) queue.push(action);
      if (!active || active === "coffee" || active === "wiggle") {
        active = undefined;
        next();
      }
    },
    preview(action: DanAction) {
      play(action, true);
    },
    setFault(value: typeof fault) {
      if (value === fault) return;
      fault = value;
      active = undefined;
      next();
    },
    stop() {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
      preload.length = 0;
    },
  };
}
