import { useLayoutEffect, useRef } from "react";
import motion from "../../public/assets/v3/motion.json";
import type { DanFrame } from "../lib/danPlayer";
import { createDanCanvas } from "../lib/danSprites";
import { OVERVIEW_COPY } from "../lib/showcaseModel";

const RECLINE_ASSET = motion.animations.recline.asset;
const RECLINE_KEY_INDEX = motion.animations.recline.keyFrame;
const RECLINE_DURATIONS = motion.animations.recline.frameDurationMs;
const REST_MS = 4600;

function reclineFrame(index: number): DanFrame {
  return { action: "recline", file: RECLINE_ASSET, index };
}

export default function ShowcaseOverview() {
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = createDanCanvas(canvas);
    renderer.draw(reclineFrame(RECLINE_KEY_INDEX));

    const media = matchMedia("(prefers-reduced-motion: reduce)");
    let inView = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clear = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const scheduleStep = (sequenceIndex: number) => {
      clear();
      if (media.matches || document.hidden || !inView) {
        renderer.draw(reclineFrame(RECLINE_KEY_INDEX));
        return;
      }
      // Gentle ankle-tap loop: hold the resting key pose, then tap through frames 1 -> 2 -> 3 -> 0.
      const frames = [1, 2, 3, RECLINE_KEY_INDEX];
      const nextFrame = frames[sequenceIndex];
      const delay = sequenceIndex === 0 ? REST_MS : (RECLINE_DURATIONS[frames[sequenceIndex - 1]] ?? 180);
      timer = setTimeout(() => {
        renderer.draw(reclineFrame(nextFrame));
        scheduleStep((sequenceIndex + 1) % frames.length);
      }, delay);
    };

    const sync = () => {
      clear();
      renderer.draw(reclineFrame(RECLINE_KEY_INDEX));
      if (!media.matches && !document.hidden && inView) {
        scheduleStep(0);
      }
    };

    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    }, { threshold: 0.15 });
    if (sectionRef.current) observer.observe(sectionRef.current);

    media.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);

    return () => {
      clear();
      observer.disconnect();
      media.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
      renderer.cancel();
    };
  }, []);

  return (
    <section
      className="sc-overview"
      id="overview"
      ref={sectionRef}
      aria-labelledby="overview-title"
      data-testid="showcase-overview"
    >
      <div className="sc-container sc-overview-inner">
        <div className="sc-overview-art">
          <canvas
            ref={canvasRef}
            className="sc-overview-dan"
            width={motion.frameWidth}
            height={motion.frameHeight}
            role="img"
            aria-label="Dead-Line Dan reclining in his chair with his feet up beside the desktop transmitter"
            data-testid="overview-dan"
          />
        </div>
        <div className="sc-overview-copy">
          <h2 id="overview-title" className="sc-overview-eyebrow">{OVERVIEW_COPY.eyebrow}</h2>
          <ol className="sc-overview-list">
            {OVERVIEW_COPY.points.map((point) => (
              <li key={point.num} className="sc-overview-item" data-testid={`overview-point-${point.num}`}>
                <span className="sc-overview-num tabular" aria-hidden="true">{point.num}</span>
                <div className="sc-overview-body">
                  <h3 className="sc-overview-heading">{point.title}</h3>
                  <p className="sc-overview-desc">{point.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
