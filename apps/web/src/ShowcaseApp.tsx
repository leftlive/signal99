import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ShowcaseDesktop, { cameraTransform, Callout, CompactSceneDetails, MenuBar } from "./components/ShowcaseDesktop";
import ShowcaseHero from "./components/ShowcaseHero";
import ShowcaseOverview from "./components/ShowcaseOverview";
import ShowcaseStrategyLab from "./components/ShowcaseStrategyLab";
import ShowcaseSystemInstall from "./components/ShowcaseSystemInstall";
import { idleStage, startDan } from "./lib/danMotion";
import { resolveShowcaseChannel } from "./lib/showcaseChannel";
import { stageGuide } from "./lib/showcaseGuide";
import {
  DESKTOP,
  NAV_LINKS,
  REVIEW_CARDS,
  SHOWCASE_STEPS,
  resolveCamera,
  type StepId,
} from "./lib/showcaseModel";
import {
  Cancelled,
  acknowledgeWalkPage,
  createCtx,
  initialScene,
  scriptFor,
  type SceneState,
} from "./lib/showcaseScene";
import "./showcase.css";

/** Scroll-pinned acts need the nav height, and a viewport tall enough to hold the stage. */
const NAV_H = 60;
/** The pinned stage scrolls through three act changes plus half a segment of dwell on Act 4. */
const SEG_TAIL = 0.5;

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const mq = matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

export default function ShowcaseApp() {
  const channel = useMemo(() => resolveShowcaseChannel(location.search), []);
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const tallEnough = useMedia("(min-width: 781px) and (min-height: 560px), (max-width: 780px) and (min-height: 760px)");
  // Reduced motion and short windows keep the act tabs but drop scroll-driven stepping.
  const pinned = !reduced && tallEnough;

  const [step, setStep] = useState<StepId>(1);
  const [replay, setReplay] = useState(0);
  const [paused, setPaused] = useState(false);
  const [started, setStarted] = useState(false);
  const [dan, setDan] = useState(idleStage);
  const [scene, setScene] = useState<SceneState>(() => initialScene(1));
  const [frameWidth, setFrameWidth] = useState(1120);

  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const savedWalkAway = useRef<SceneState | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  const motion = useRef<ReturnType<typeof startDan> | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const prevCameraKey = useRef("");
  const prevFrameKey = useRef("");
  const camAnimUntil = useRef(0);
  const storyRef = useRef<HTMLElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const scrollLockUntil = useRef(0);

  // Walkthrough Dan sprite engine.
  useLayoutEffect(() => {
    motion.current = startDan(setDan);
    return () => {
      motion.current?.stop();
      motion.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => setFrameWidth(viewport.clientWidth);
    const resize = new ResizeObserver(measure);
    resize.observe(viewport);
    measure();
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio >= 0.35) {
        setStarted(true);
        visibility.disconnect();
      }
    }, { threshold: 0.35 });
    visibility.observe(viewport);
    return () => {
      resize.disconnect();
      visibility.disconnect();
    };
  }, []);

  /** Scroll distance of one act inside the pinned section. */
  const segmentPx = useCallback(() => {
    const story = storyRef.current;
    const pin = pinRef.current;
    if (!story || !pin) return 0;
    return Math.max(1, (story.offsetHeight - pin.offsetHeight) / (3 + SEG_TAIL));
  }, []);

  // Scroll position -> Act 1..4 while the stage is pinned.
  useEffect(() => {
    if (!pinned) return;
    const pick = () => {
      if (performance.now() < scrollLockUntil.current) return;
      const story = storyRef.current;
      if (!story) return;
      const y = NAV_H - story.getBoundingClientRect().top;
      const next = (y < 0 ? 1 : Math.min(4, 1 + Math.floor(y / segmentPx()))) as StepId;
      setStep((prev) => (prev === next ? prev : next));
    };
    pick();
    window.addEventListener("scroll", pick, { passive: true });
    window.addEventListener("resize", pick);
    return () => {
      window.removeEventListener("scroll", pick);
      window.removeEventListener("resize", pick);
    };
  }, [pinned, segmentPx]);

  const goToStep = useCallback((target: StepId) => {
    setStep(target);
    const story = storyRef.current;
    if (!pinned || !story) return;
    const top = window.scrollY + story.getBoundingClientRect().top - NAV_H + (target - 1 + 0.3) * segmentPx();
    scrollLockUntil.current = performance.now() + 650;
    window.scrollTo({ top: Math.max(0, Math.round(top)), behavior: "auto" });
    // Scrolling during the lock is ignored; re-read the position once it ends.
    window.setTimeout(() => window.dispatchEvent(new Event("scroll")), 670);
  }, [pinned, segmentPx]);

  // Run the timeline for the active Walkthrough Act.
  useLayoutEffect(() => {
    const saved = step === 3 ? savedWalkAway.current : null;
    setScene(saved ?? initialScene(step));
    if (!started || saved) return;
    const { ctx, cancel } = createCtx({
      update: (fn) => setScene((s) => fn(s)),
      get: () => sceneRef.current,
      beginDan: (call) => motion.current?.begin(call),
      resolveDan: (id, action, hold) => motion.current?.resolve(id, action, hold) ?? Promise.resolve(false),
      isPaused: () => pausedRef.current,
    });
    const script = scriptFor(step, () => reducedRef.current);
    script(ctx).catch((err) => {
      if (!(err instanceof Cancelled)) console.warn(err);
    });
    return () => {
      cancel();
      motion.current?.reset();
    };
  }, [step, replay, started]);

  useLayoutEffect(() => {
    if (step === 3 && scene.walkPages.length > 0) {
      savedWalkAway.current = { ...scene, review: undefined, pulse: undefined };
    }
  }, [step, scene]);

  const frameSize = { w: frameWidth, h: frameWidth * DESKTOP.h / DESKTOP.w };
  const compactScene = frameWidth < 740;
  const camera = resolveCamera(step, scene);
  const guide = stageGuide(step, scene, dan);
  const cameraKey = `${camera.x},${camera.y},${camera.w},${camera.h}`;
  const frameKey = `${frameSize.w}x${frameSize.h}`;
  if (prevFrameKey.current && prevFrameKey.current !== frameKey) {
    camAnimUntil.current = 0;
  } else if (prevCameraKey.current && prevCameraKey.current !== cameraKey) {
    camAnimUntil.current = performance.now() + 560;
  }
  prevCameraKey.current = cameraKey;
  prevFrameKey.current = frameKey;
  const animateCamera = !reduced && performance.now() < camAnimUntil.current;

  const openReview = () => setScene((s) => ({ ...s, review: s.walkPages[0]?.code }));
  const closeReview = () => {
    if (!compactScene) viewportRef.current?.querySelector<HTMLElement>(".dk-clickable")?.focus({ preventScroll: true });
    setScene((s) => ({ ...s, review: undefined }));
  };
  const ackWalkthroughPager = () => {
    if (sceneRef.current.walkPages[0]?.state !== "ringing") return;
    motion.current?.reset();
    setScene(acknowledgeWalkPage);
  };

  const currentPage = scene.walkPages[0];
  const review = scene.review ? REVIEW_CARDS[scene.review] : undefined;

  return (
    <div
      className="sc"
      data-active-step={step}
      data-paused={paused || undefined}
      data-channel={channel}
      onPointerDownCapture={() => motion.current?.activity()}
      onKeyDownCapture={() => motion.current?.activity()}
    >
      <a className="sc-skip sc-btn sc-btn--primary" href="#main-content">Skip to content</a>
      <nav className="sc-nav" aria-label="Primary">
        <div className="sc-container sc-nav-inner">
          <a className="sc-brand" href="#top"><span>SIGNAL<span className="sc-brand-dash">-</span>99</span></a>
          <div className="sc-nav-links">
            {NAV_LINKS.filter(({ href }) => href !== "#compare").map(({ href, label }) => (
              <a key={href} className="sc-nav-link" href={href}>{label}</a>
            ))}
          </div>
        </div>
      </nav>

      <main id="main-content" tabIndex={-1}>
        <ShowcaseHero />
        <ShowcaseOverview />
        <section className="pg-story" id="walkthrough" ref={storyRef} aria-labelledby="walkthrough-title" data-testid="walkthrough-section" data-pinned={pinned}>
          <div className="pg-story-pin" ref={pinRef}>
          <div className="sc-container pg-story-inner">
            <div className="pg-story-heading">
              <h2 id="walkthrough-title" className="sc-h2">A shift in four acts</h2>
              <span className="pg-demo-label">
                Scripted demo{pinned && <>{" · "}<span className="pg-scroll-hint" data-testid="walkthrough-scroll-hint">Scroll to step through the acts</span></>}
              </span>
              <div className="pg-story-controls">
                <button type="button" className="pg-ctrl-btn" aria-pressed={paused} onClick={() => setPaused((value) => !value)} data-testid="walkthrough-pause">
                  {paused ? "Resume" : "Pause"}
                </button>
                <button type="button" className="pg-ctrl-btn" onClick={() => {
                  if (step === 3) savedWalkAway.current = null;
                  setPaused(false);
                  setReplay((value) => value + 1);
                }} data-testid="walkthrough-replay">
                  Replay
                </button>
              </div>
            </div>
            <ol className="pg-stepper" aria-label="Walkthrough acts">
              {SHOWCASE_STEPS.map(({ id, label }) => (
                <li key={id}>
                  <button type="button" aria-current={step === id ? "step" : undefined} onClick={() => goToStep(id)} data-testid={`step-dot-${id}`}>
                    {label}
                  </button>
                </li>
              ))}
            </ol>
            <div className="dk-screen" data-testid="desktop-frame">
              <MenuBar step={step} scene={scene} />
              <div className="dk-viewport" ref={viewportRef}>
                <div
                  className="dk-desktop"
                  data-camera-animate={animateCamera || undefined}
                  style={{ width: DESKTOP.w, height: DESKTOP.h, transform: cameraTransform(camera, frameSize.w, frameSize.h) }}
                >
                  <ShowcaseDesktop
                    step={step}
                    scene={scene}
                    dan={dan}
                    guide={guide}
                    reduced={reduced}
                    compact={compactScene}
                    boardEntries={scene.pins}
                    onPagerOpen={openReview}
                    onPagerAck={ackWalkthroughPager}
                    onReviewClose={closeReview}
                  />
                </div>
              </div>
            </div>
            {compactScene && (
              <div className="pg-compact-guide">
                <Callout guide={guide} />
                <CompactSceneDetails step={step} scene={scene} />
              </div>
            )}
            {compactScene && step === 3 && currentPage && (
              <div className="pg-mobile-pager">
                <button type="button" className="sc-btn sc-btn--ghost" onClick={review ? closeReview : openReview} aria-expanded={!!review} aria-controls="compact-review">
                  {review ? "Close review" : "Open review"}
                </button>
                <button type="button" className="sc-btn sc-btn--ghost" aria-disabled={currentPage.state === "acked"} onClick={() => { if (currentPage.state !== "acked") ackWalkthroughPager(); }}>
                  {currentPage.state === "acked" ? "ACKED" : "ACK page"}
                </button>
                <div className="pg-mobile-review" id="compact-review" hidden={!review}>
                  {review && (
                    <>
                      <strong>{review.title}</strong>
                      <p>{review.summary}</p>
                      <ul>{review.checks.map((check) => <li key={check}>{check}</li>)}</ul>
                      <p>{review.next}</p>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
          </div>
        </section>
        <ShowcaseStrategyLab channel={channel} />
        <ShowcaseSystemInstall />
      </main>
      <footer className="sc-footer">
        <div className="sc-container sc-footer-inner">
          <a className="sc-brand" href="#top"><span>SIGNAL<span className="sc-brand-dash">-</span>99</span></a>
          <a href="https://github.com/leftlive/signal99">GitHub</a>
        </div>
      </footer>
    </div>
  );
}
