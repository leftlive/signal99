// Test helper: where a duty's workdir currently lives. While a duty is
// dispatched its files are in <state>/active-work (REQ-88).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function wdirOf(repo: string, w: string): string {
  const state = join(repo, ".signal99");
  const a = join(state, "active.json");
  if (existsSync(a)) {
    const id = (JSON.parse(readFileSync(a, "utf8")) as { dutyId: string }).dutyId;
    const c = JSON.parse(readFileSync(join(state, "duties", id, "contract.json"), "utf8")) as { workdir: string };
    if (c.workdir === w) return join(state, "active-work");
  }
  return join(repo, w);
}
