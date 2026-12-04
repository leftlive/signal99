import { useLayoutEffect, useRef } from "react";
import motion from "../../public/assets/v3/motion.json";
import { createDanCanvas } from "../lib/danSprites";
import type { DanFrame } from "../lib/danPlayer";

export default function DanSprite({ frame }: { frame: DanFrame }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<ReturnType<typeof createDanCanvas> | undefined>(undefined);

  useLayoutEffect(() => {
    const render = createDanCanvas(canvas.current!);
    renderer.current = render;
    return () => render.cancel();
  }, []);
  useLayoutEffect(() => renderer.current?.draw(frame), [frame]);

  return (
    <div className="dan-sprite-viewport">
      <canvas ref={canvas} className="dan-sprite-canvas"
        width={motion.frameWidth} height={motion.frameHeight}
        role="img" aria-label="Dead-Line Dan, pixel switchboard operator" />
    </div>
  );
}
