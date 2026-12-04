import { setTimeout as delay } from "node:timers/promises";

export async function waitForTriage(base, channel, id) {
  const url = new URL(`/api/signals/${encodeURIComponent(channel)}/${encodeURIComponent(id)}`, base);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const check = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!check.ok) throw new Error(`Signal status HTTP ${check.status}`);
    const status = await check.json();
    if (status.triage && status.triage.decision !== "PENDING") return status;
    await delay(100);
  }
  throw new Error(`Signal ${id} remained pending. Configure authenticated Kiro or use the isolated ACP test substitute.`);
}
