import { createDanPlayer, idleStage, type DanResult, type DanStage } from "../../web/src/lib/danPlayer";

declare function nativeFrame(file: string, index: number, action: string, phase: string, id: string): void;
declare function nativeReducedMotion(): boolean;

const outcomes: Readonly<Record<string, DanResult>> = {
  "911": "emergency911", "404": "blocked404", "200": "page200", "001": "held",
};

function draw({ frame, phase, call }: DanStage) {
  nativeFrame(frame.file, frame.index, frame.action, phase, call?.id ?? "");
}

const player = createDanPlayer(draw, nativeReducedMotion, "desktop");

Object.assign(globalThis, {
  danStart() {
    if (nativeReducedMotion()) draw(idleStage);
    else player.setAmbientEnabled(true);
  },
  danActivity() { player.activity(); },
  danUpdateMotion() { player.setAmbientEnabled(!nativeReducedMotion()); },
  danDismiss(id: string) { player.dismiss(id); },
  danFault(fault: "lost" | "stale" | "") {
    player.setFault(fault || undefined);
  },
  danSignal(id: string, code: string) {
    if (Object.hasOwn(outcomes, code)) player.begin({ id, source: "live", label: code }, outcomes[code]);
  },
});
