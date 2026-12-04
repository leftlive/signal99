import motion from "../../public/assets/v3/motion.json";
import { createDanPlayer, type DanAction, type DanResult, type DanStage } from "./danPlayer";
import { preloadDanSprites } from "./danSprites";

export { createDanPlayer, idleStage, type DanAction, type DanFrame, type DanResult, type DanStage } from "./danPlayer";
export type { DanCall } from "./danPlayer";
export const asset = (name: string) => `/assets/v3/${name}`;
export const actions = (Object.keys(motion.animations) as DanAction[]).filter((action) => action !== "sleep");
const resultLabel: Record<DanResult, string> = {
  drop: "Discarded", held: "Queued", continue: "Reply to worker", retry: "Retry reply",
  blocked404: "Needs your decision", page200: "Page sent", emergency911: "Emergency page",
};

export function stageCaption({ call, phase, frame }: DanStage): string {
  if (phase === "fault") return frame.action === "lost" ? "LINK LOST" : "OP STALE";
  if (phase === "preview") return "SCRIPTED POSE PREVIEW";
  if (!call) return "";
  if (call.source === "live") {
    const label = phase === "result" ? resultLabel[frame.action as DanResult] : "Replaying a completed decision";
    return `${label} · ${call.label}`;
  }
  const label = phase === "answering" ? "Answering"
    : phase === "waiting" ? "Awaiting decision"
    : resultLabel[frame.action as DanResult];
  return `Script · ${label} · ${call.label}`;
}

export function startDan(draw: (stage: DanStage) => void) {
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  const player = createDanPlayer(draw, () => media.matches);
  preloadDanSprites();
  let inView = false;
  const update = () => player.setAmbientEnabled(inView && !document.hidden && !media.matches);
  document.addEventListener("visibilitychange", update);
  media.addEventListener("change", update);
  return {
    ...player,
    setAmbientEnabled(enabled: boolean) {
      inView = enabled;
      update();
    },
    stop() {
      document.removeEventListener("visibilitychange", update);
      media.removeEventListener("change", update);
      player.stop();
    },
  };
}

export function watchDanVisibility(view: Element, player: ReturnType<typeof startDan>) {
  const observer = new IntersectionObserver(([entry]) => player.setAmbientEnabled(entry.isIntersecting));
  observer.observe(view);
  return () => {
    observer.disconnect();
    player.setAmbientEnabled(false);
  };
}
