import { useEffect, useState } from "react";
import { nextHealth, type Health } from "./health";
import { computeStandby, type ServerLiveness } from "./liveness";
import { applyInit, upsert, type PagerPage } from "./pagerModel";

export type Signal = {
  id: string;
  source: string;
  demonstration?: true;
  content: string;
  receivedAt: string;
  triage: {
    decision: "PASS" | "DROP" | "PENDING";
    urgency_code: PagerPage["code"];
    reason: string;
    mode: "kiro" | "claude" | "codex" | "explicit" | "recorded" | "pending";
  };
};
export type Rules = { directive: string; active: boolean };
type StreamEvent = {
  rules?: Rules;
  signals?: Signal[];
  signal?: Signal;
  pages?: PagerPage[];
  page?: PagerPage;
  liveness?: ServerLiveness;
  health?: unknown;
  muted?: boolean;
};

export const streamLimit = 50;

export function useTransmitter(channel: string, onSignal?: (signal: Signal) => void, enabled = true) {
  const [signals, setSignals] = useState<Signal[]>([]);
  const [muted, setMuted] = useState(false);
  const [pages, setPages] = useState<PagerPage[]>([]);
  const [rules, setRules] = useState<Rules>();
  const [health, setHealth] = useState<Health | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState<number | null>(null);
  const [live, setLive] = useState<{ snapshot: ServerLiveness; at: number }>();
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (!enabled) return;
    const stream = new EventSource(`/api/stream/${channel}`);
    stream.onerror = () => setConnected(false);
    const receive = (event: MessageEvent<string>) => {
      const data = JSON.parse(event.data) as StreamEvent;
      const at = Date.now();
      setLastEvent(at);
      setNow(at);
      setHealth((prev) => nextHealth(prev, data));
      if (data.liveness) setLive({ snapshot: data.liveness, at });

      if (data.rules) setRules(data.rules);
      if ((event.type === "init" || event.type === "sound") && typeof data.muted === "boolean") setMuted(data.muted);
      if (event.type === "init") {
        setSignals([...(data.signals ?? [])].reverse());
        setPages((prev) => applyInit(prev, data.pages ?? []));
        setConnected(true);
      }
      if (data.page) {
        const page = data.page;
        setPages((prev) => upsert(prev, page));
      }
      if (data.signal) {
        const signal = data.signal;
        setSignals((prev) => [signal, ...prev.filter((row) => row.id !== signal.id)].slice(0, streamLimit));
        onSignal?.(signal);
      }
    };
    for (const event of ["init", "signal", "page", "heartbeat", "liveness", "rules", "health", "sound"]) {
      stream.addEventListener(event, receive);
    }
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(tick);
      stream.close();
    };
  }, [channel, onSignal, enabled]);

  const standby = computeStandby(
    connected, lastEvent, live?.snapshot ?? null, live?.at ?? null, now,
    pages.filter((page) => !page.demonstration && page.state !== "resolved").length,
  );
  return { signals, pages, rules, setRules, health, standby, muted, worker: live?.snapshot.lastWorker };
}
