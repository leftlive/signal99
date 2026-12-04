import { fileURLToPath } from "node:url";
import { requireCrewNode } from "./runtime.mjs";

requireCrewNode();
const port = process.env.PORT;
if (!port || !/^\d+$/.test(port) || Number(port) > 65535) {
  throw new Error("SIGNAL-99 requires a valid PORT from Crew.");
}
process.env.SIGNAL99_CREW_APP = "1";
process.env.SIGNAL99_WEB_DIST = fileURLToPath(new URL("./web/", import.meta.url));
process.env.SIGNAL99_CREW_SKILL = fileURLToPath(new URL("./skills/signal99/", import.meta.url));
await import("./server.mjs");
