import { useEffect, useState } from "react";

export type CrewWatchSummary = { on: boolean; watching: number; binned: number };

/** Counts of the Crew chats SIGNAL-99 watches. Null until the first answer. */
export function useCrewWatch(channel: string, enabled: boolean): CrewWatchSummary | null {
  const [summary, setSummary] = useState<CrewWatchSummary | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const load = () => void fetch(`/api/watch-summary/${encodeURIComponent(channel)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((value) => { if (!stopped && value && typeof value.watching === "number") setSummary(value); })
      .catch(() => {});
    load();
    const timer = setInterval(load, 15_000);
    return () => { stopped = true; clearInterval(timer); };
  }, [channel, enabled]);
  return summary;
}
