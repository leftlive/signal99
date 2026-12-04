import { appWebOrigin } from "@kirocrew/app-sdk";
import { mountDesktopDan } from "./dan";
import { useLayoutEffect, useRef, useState } from "react";

const size = 160;

export default function DanOverlay() {
  const bridge = window.kirocrewDesktopWindow;
  const origin = appWebOrigin("signal99");
  const span = bridge?.level >= 2 && typeof bridge.onActive === "function" && typeof bridge.onDrag === "function";
  const canDrag = span && typeof bridge.beginDrag === "function" && typeof bridge.endDrag === "function";
  const [display, setDisplay] = useState({ active: !span });
  const [hidden, setHidden] = useState(false);
  const [firstFrame, setFirstFrame] = useState(false);
  const [board, setBoard] = useState({ heading: "LINK LOST", count: "—" });
  const stage = useRef(null);
  const canvas = useRef(null);
  const animation = useRef(null);
  const hit = useRef(null);
  const gesture = useRef(null);
  const dragging = useRef(false);
  const suppressedClick = useRef(false);
  const loaded = useRef(false);
  const shown = display.active && !hidden;

  function syncAnimation(activity = false) {
    animation.current?.visibility(shown, activity);
  }

  function reportHit() {
    if (!bridge) return;
    if (!shown || !loaded.current || !hit.current) return bridge.setHitRegions([]);
    const { x, y, width, height } = hit.current.getBoundingClientRect();
    bridge.setHitRegions([{ x, y, width, height }]);
  }

  useLayoutEffect(() => {
    if (!bridge || !origin) return;
    const offActive = span ? bridge.onActive((state) => setDisplay(state)) : undefined;
    const offDrag = span ? bridge.onDrag((phase, x, y) => {
      dragging.current = phase !== "end";
      if (Number.isFinite(x) && Number.isFinite(y)) {
        setDisplay((state) => ({ ...state, x, y }));
      }
    }) : undefined;
    const offShortcut = bridge.onShortcut((id) => {
      if (id === "toggle-dan") setHidden((value) => !value);
    });
    const releaseDrag = () => {
      if (dragging.current || gesture.current?.started) bridge.endDrag?.();
      gesture.current = null;
    };
    window.addEventListener("pointerup", releaseDrag);
    window.addEventListener("pointercancel", releaseDrag);
    // Spanning copies receive their active display only after ready. The first
    // frame is transparent, with no hit regions until the active sprite loads.
    let second;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => bridge.ready()); });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      offActive?.();
      offDrag?.();
      offShortcut?.();
      window.removeEventListener("pointerup", releaseDrag);
      window.removeEventListener("pointercancel", releaseDrag);
      bridge.setHitRegions([]);
    };
  }, [bridge, origin, span]);

  useLayoutEffect(() => {
    if (!display.active || !canvas.current) return;
    animation.current = mountDesktopDan(canvas.current, () => {
      loaded.current = true;
      setFirstFrame(true);
    }, setBoard);
    return () => {
      animation.current?.stop();
      animation.current = null;
      loaded.current = false;
      setFirstFrame(false);
    };
  }, [display.active]);

  useLayoutEffect(() => {
    if (!display.active) loaded.current = false;
    reportHit();
    syncAnimation();
    window.addEventListener("resize", reportHit);
    return () => window.removeEventListener("resize", reportHit);
  }, [shown, display.active, display.x, display.y, firstFrame]);

  if (!bridge || !origin) return null;
  return (
    <>
      <style>{`html,body,#root {background:transparent !important; overflow:hidden}
        body::before {display:none !important}
        .s99-dan-frame {position:absolute; inset:0; width:100%; height:100%; image-rendering:pixelated; border:0; pointer-events:none}
        .s99-dan-board {position:absolute;left:53.75%;top:16%;width:22.5%;height:11.8%;
          pointer-events:none;text-align:center;color:#cadfb8;font:600 6px/1.2 ui-monospace, monospace}
        .s99-dan-board b {display:block;font-size:6px;color:#eee;white-space:nowrap}
        .s99-dan-hit {position:absolute; inset:13px 3px 13px 9px; padding:0; border:0;
          background:transparent; cursor:pointer; touch-action:none; -webkit-app-region:no-drag}`}</style>
      {display.active && <div
        ref={stage}
        hidden={!shown}
        style={{ position: "fixed", width: size, height: size,
          left: display.x, top: display.y, right: display.x == null ? 24 : undefined,
          bottom: display.y == null ? 58 : undefined }}
      >
        <canvas ref={canvas} className="s99-dan-frame" aria-label="Dan, your on-call assistant" width={size} height={size} />
        {firstFrame && <div className="s99-dan-board">{board.heading}<b>{board.count}</b></div>}
        <button className="s99-dan-hit" ref={hit} type="button" tabIndex={-1}
          aria-label="Show the SIGNAL-99 pager"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            syncAnimation(true);
            suppressedClick.current = false;
            if (canDrag) gesture.current = { x: event.clientX, y: event.clientY, started: false };
          }}
          onPointerLeave={() => {
            if (!gesture.current?.started) gesture.current = null;
          }}
          onPointerMove={(event) => {
            const press = gesture.current;
            if (!press || press.started || !(event.buttons & 1)) return;
            if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
            press.started = true;
            suppressedClick.current = true;
            const bounds = stage.current.getBoundingClientRect();
            bridge.beginDrag({ offsetX: press.x - bounds.x, offsetY: press.y - bounds.y, width: size, height: size });
          }}
          onClick={() => {
            if (suppressedClick.current || dragging.current) return;
            const { x, y, width, height } = hit.current.getBoundingClientRect();
            bridge.open("receiver", span ? { anchor: { x, y, width, height } } : undefined);
          }}
        />
      </div>}
    </>
  );
}
