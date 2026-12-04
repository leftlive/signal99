import motion from "../../apps/web/public/assets/v3/motion.json";
import { danAsset } from "../../apps/web/src/lib/danSprites";

const { frameWidth: width, frameHeight: height } = motion;
type Job = { id: number; file: string };
const worker = self as unknown as {
  onmessage: (event: MessageEvent<Job>) => void;
  postMessage: (reply: { id: number; image?: ImageBitmap }, transfer?: Transferable[]) => void;
};

// Clear only edge-connected CRT matte within each independently registered cel.
function clearMatte({ data }: ImageData) {
  const queue: number[] = [];
  function add(pixel: number) {
    const i = pixel * 4;
    if (data[i] !== 8 || data[i + 1] !== 9 || data[i + 2] !== 11 || data[i + 3] !== 255) return;
    data[i + 3] = 0;
    queue.push(pixel);
  }
  for (let x = 0; x < width; x++) {
    add(x);
    add((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    add(y * width);
    add(y * width + width - 1);
  }
  for (let i = 0; i < queue.length; i++) {
    const pixel = queue[i];
    if (pixel % width > 0) add(pixel - 1);
    if (pixel % width < width - 1) add(pixel + 1);
    if (pixel >= width) add(pixel - width);
    if (pixel < width * (height - 1)) add(pixel + width);
  }
}

worker.onmessage = async ({ data: { id, file } }) => {
  try {
    const response = await fetch("/apps/signal99/api/desktop/files" + danAsset(file));
    if (!response.ok) throw new Error("Dan sheet unavailable");
    const source = await createImageBitmap(await response.blob());
    if (file === motion.ambient.transmitter.asset || file === motion.board.asset) {
      worker.postMessage({ id, image: source }, [source]);
      return;
    }
    const canvas = new OffscreenCanvas(source.width, source.height);
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(source, 0, 0);
    source.close();
    for (let x = 0; x < canvas.width; x += width) {
      const frame = context.getImageData(x, 0, width, height);
      clearMatte(frame);
      context.putImageData(frame, x, 0);
    }
    const image = canvas.transferToImageBitmap();
    worker.postMessage({ id, image }, [image]);
  } catch {
    worker.postMessage({ id });
  }
};
