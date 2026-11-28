import { useEffect, useState } from "react";
import { nextHealth, type Health } from "./health";
import { computeStandby, type ServerLiveness } from "./liveness";
import { applyInit, upsert, type PagerPage } from "./pagerModel";

export type Signal = {
  id: string;
  source: string;
  content: string;
  receivedAt: string;
  triage: {
    decision: "PASS" | "DROP";
    urgency_code: PagerPage["code"];
    reason: string;
    mode: "llm" | "local-fallback";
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
};

export const streamLimit = 50;

export function useTransmitter(channel: string, onSignal: (signal: Signal) => void) {
  const [signals, setSignals] = useState<Signal[]>([]);
  const [pages, setPages] = useState<PagerPage[]>([]);
  const [rules, setRules] = useState<Rules>();
  const [health, setHealth] = useState<Health | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState<number | null>(null);
  const [live, setLive] = useState<{ snapshot: ServerLiveness; at: number }>();
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const stream = new EventSource(`/api/stream/${channel}`);
    stream.onerror = () => setConnected(false);
    const receive = (event: MessageEvent<string>) => {
      const data = JSON.parse(event.data) as StreamEvent;
      const at = Date.now();
      setLastEvent(at);
      setNow(at);
      setHealth((prev) => nextHealth(prev, data));
      if (data.liveness) setLive({ snapshot: data.liveness, at });

      if (event.type === "init") {
        setRules(data.rules);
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
        onSignal(signal);
      }
    };
    for (const event of ["init", "signal", "page", "heartbeat", "liveness"]) {
      stream.addEventListener(event, receive);
    }
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(tick);
      stream.close();
    };
  }, [channel, onSignal]);

  const standby = computeStandby(
    connected, lastEvent, live?.snapshot ?? null, live?.at ?? null, now,
    pages.filter((page) => page.state !== "resolved").length,
  );
  return { signals, pages, rules, setRules, health, standby, worker: live?.snapshot.lastWorker };
}
