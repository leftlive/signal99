import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";

const [source, destination] = process.argv.slice(2);
const motion = JSON.parse(await readFile(join(source, "motion.json"), "utf8"));
const files = new Set([
  "motion.json", motion.sharedIdle, motion.ambient.transmitter.asset, motion.board.asset,
  ...Object.values(motion.animations).map(({ asset }) => asset),
]);
await Promise.all([...files].map((file) => copyFile(join(source, file), join(destination, file))));
