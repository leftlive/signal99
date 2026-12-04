import motion from "../../public/assets/v3/motion.json";
import type { DanFrame } from "./danPlayer";

export const danAsset = (name: string) => `${import.meta.env?.BASE_URL ?? "/"}assets/v3/${name}`;
export const danFiles = [...new Set([
  motion.sharedIdle,
  ...Object.values(motion.animations).map(({ asset }) => asset),
  motion.ambient.transmitter.asset,
])];

export function loadDanSprites<T>(decode: (file: string) => Promise<T>) {
  const cache = new Map<string, { ready?: T; pending: Promise<T> }>();
  function load(file: string) {
    const cached = cache.get(file);
    if (cached) return cached;
    const entry: { ready?: T; pending: Promise<T> } = {
      pending: decode(file).then((image) => {
        entry.ready = image;
        return image;
      }).catch((error) => {
        cache.delete(file);
        throw error;
      }),
    };
    cache.set(file, entry);
    return entry;
  }
  return load;
}

const browserImages = loadDanSprites(async (file) => {
  const image = new Image();
  image.src = danAsset(file);
  await image.decode();
  return image;
});

export function preloadDanSprites() {
  for (const file of [motion.board.asset, ...danFiles]) void browserImages(file).pending.catch(() => {});
}

export function createDanCanvas(
  canvas: HTMLCanvasElement,
  load = browserImages as ReturnType<typeof loadDanSprites<CanvasImageSource>>,
  desktop = false,
) {
  const context = canvas.getContext("2d")!;
  const { frameWidth: width, frameHeight: height, ambient: { transmitter } } = motion;
  let requested = 0;
  return {
    draw(frame: DanFrame, painted?: () => void) {
      const request = ++requested;
      const sheet = load(frame.file);
      const prop = frame.action === "recline" ? load(transmitter.asset) : undefined;
      const board = desktop ? load(motion.board.asset) : undefined;
      function present(image: CanvasImageSource, layer?: CanvasImageSource, chalkboard?: CanvasImageSource) {
        if (request !== requested) return;
        context.clearRect(0, 0, width, height);
        if (desktop) {
          context.save();
          context.imageSmoothingEnabled = false;
          context.beginPath();
          context.ellipse(80, 81, 76, 76, 0, 0, 2 * Math.PI);
          context.fillStyle = "#08090b";
          context.fill();
          if (chalkboard) context.drawImage(chalkboard, 78, 25, 52, 30);
          // Keep the same head and basket breakouts as the native desktop Dan.
          if (frame.action === "recline") context.rect(12, 8, 66, 43);
          else {
            context.rect(17, 14, 74, 43);
            context.rect(8, 113, 34, 35);
          }
          context.clip();
        }
        context.drawImage(image, frame.index * width, 0, width, height, 0, 0, width, height);
        if (layer) context.drawImage(layer, transmitter.x, transmitter.y);
        if (desktop) context.restore();
        canvas.dataset.action = frame.action;
        canvas.dataset.frame = String(frame.index);
        painted?.();
      }
      if (sheet.ready && (!prop || prop.ready) && (!board || board.ready)) present(sheet.ready, prop?.ready, board?.ready);
      else void Promise.all([sheet.pending, prop?.pending, board?.pending]).then(([image, layer, chalkboard]) => {
        present(image, layer, chalkboard);
      }).catch(() => {
        // A failed or late decode leaves the last complete cel in place.
      });
    },
    cancel() { requested++; },
  };
}
