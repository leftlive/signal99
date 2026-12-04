import { idleStage, createDanPlayer, type DanResult, type DanStage } from "../../apps/web/src/lib/danPlayer";
import { createDanCanvas, danFiles, loadDanSprites } from "../../apps/web/src/lib/danSprites";
import type { PagerPage } from "../../apps/web/src/lib/pagerModel";
import type { ServerLiveness } from "../../apps/web/src/lib/liveness";
import { DAN_CREW_CHANNEL } from "../channel.mjs";

type Board = { heading: string; count: string };
export function mountDesktopDan(canvas: HTMLCanvasElement, ready: () => void, showBoard: (board: Board) => void) {
  const prefix = "/apps/signal99";
  let presented = false;
  const worker = new Worker(prefix + "/api/desktop/files/desktop/dan-sprites.worker.mjs");
  let job = 0;
  const pending = new Map<number, (image?: ImageBitmap) => void>();
  worker.onmessage = ({ data: { id, image } }) => {
    pending.get(id)?.(image);
    pending.delete(id);
  };
  worker.onerror = () => {
    for (const finish of pending.values()) finish();
    pending.clear();
  };

  const load = loadDanSprites<CanvasImageSource>((file) => new Promise((resolve, reject) => {
    const id = ++job;
    pending.set(id, (image) => {
      if (image) resolve(image);
      else reject(new Error(`Dan sprite could not prepare ${file}`));
    });
    worker.postMessage({ id, file });
  }));
  const renderer = createDanCanvas(canvas, load, true);
  function render(next: DanStage) {
    renderer.draw(next.frame, () => {
      if (!presented) { presented = true; ready(); }
      canvas.dataset.phase = next.phase;
      canvas.dataset.signalId = next.call?.id ?? "";
    });
  }
  render(idleStage);
  for (const file of danFiles) void load(file).pending.catch(() => {});

  const media = matchMedia("(prefers-reduced-motion: reduce)");
  const player = createDanPlayer(render, () => media.matches);
  let shown = true;
  const updateAmbient = () => player.setAmbientEnabled(shown && !document.hidden && !media.matches);
  document.addEventListener("visibilitychange", updateAmbient);
  media.addEventListener("change", updateAmbient);
  updateAmbient();

  const outcomes: Record<string, DanResult> = { "911": "emergency911", "404": "blocked404", "200": "page200", "001": "held" };
  let stream: EventSource;
  let retry: ReturnType<typeof setTimeout>;
  let retryMs = 1000;
  const pagesById = new Map<string, PagerPage>();
  let heading = "LINK LOST";
  function updateBoard() {
    const pending = [...pagesById.values()].filter((page) => !page.demonstration && page.state !== "resolved");
    const acked = pending.filter((page) => page.state === "acked").length;
    showBoard({ heading, count: heading === "LINK LOST" ? "—" : acked ? `${pending.length} / ${acked} ACK` : String(pending.length) });
  }

  function applyLiveness(live?: ServerLiveness) {
    const op = live?.operator;
    const stale = live && op && Date.parse(live.serverNow) - Date.parse(op.lastSeenAt) >= 46_000;
    heading = stale ? "OP STALE" : "PENDING";
    player.setFault(stale ? "stale" : undefined);
    updateBoard();
  }

  // Snapshots restore liveness and suppress already-acknowledged visual calls.
  // The Receiver alone sends ACK and plays the ring.
  function connect() {
    const current = new EventSource(`${prefix}/api/stream/${encodeURIComponent(DAN_CREW_CHANNEL)}`);
    stream = current;
    current.addEventListener("init", (event) => {
      const { liveness, pages } = JSON.parse(event.data);
      retryMs = 1000;
      canvas.dataset.link = "connected";
      player.setFault(undefined);
      pagesById.clear();
      for (const page of pages ?? []) pagesById.set(page.signalId, page);
      applyLiveness(liveness);
      for (const page of pages ?? []) if (page.state !== "ringing") player.dismiss(page.signalId);
    });
    current.onerror = () => {
      current.close();
      canvas.dataset.link = "lost";
      heading = "LINK LOST";
      updateBoard();
      player.setFault("lost");
      retry = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 30_000);
    };
    for (const type of ["heartbeat", "liveness", "page"]) {
      current.addEventListener(type, (event) => {
        const { liveness, page } = JSON.parse((event as MessageEvent).data);
        if (page?.state === "resolved") pagesById.delete(page.signalId);
        else if (page) pagesById.set(page.signalId, page);
        if (page && page.state !== "ringing") player.dismiss(page.signalId);
        applyLiveness(liveness);
      });
    }
    current.addEventListener("signal", (event) => {
      const { page } = JSON.parse(event.data);
      if (typeof page?.signalId !== "string" || !Object.hasOwn(outcomes, page.code)) return;
      if (page.state === "ringing") pagesById.set(page.signalId, page);
      updateBoard();
      if (page.state === "ringing") player.begin({ id: page.signalId, source: "live", label: page.code }, outcomes[page.code]!);
      else player.dismiss(page.signalId);
    });
  }
  connect();
  return {
    visibility(visible: boolean, activity = false) {
      shown = visible;
      updateAmbient();
      if (visible && activity) player.activity();
    },
    stop() {
      media.removeEventListener("change", updateAmbient);
      document.removeEventListener("visibilitychange", updateAmbient);
      clearTimeout(retry);
      stream.close();
      player.stop();
      renderer.cancel();
      worker.terminate();
      for (const finish of pending.values()) finish();
      pending.clear();
    },
  };
}
