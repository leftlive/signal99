import { useEffect, useRef, useState } from "react";
import { crewLabels as words } from "../lib/crewLabels";
import type { PagerPage } from "../lib/pagerModel";
import type { Signal } from "../lib/useTransmitter";

type Phase = "ready" | "running" | "awaiting-ack" | "done" | "hidden";
type Verification = { run: string; ids?: [string, string] };
type Result = { triage?: Signal["triage"]; page?: PagerPage };

const read = <T,>(key: string): T | null => {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
};

/** The one-button check of the AI filter and the pager. Shown only while the chat watch is off. */
export default function CrewFirstRun({ channel, linkOk, onAudioGesture }: { channel: string; linkOk: boolean; onAudioGesture: () => void }) {
  const doneKey = `signal99:crew-guide-done:v3:${channel}`;
  const runKey = doneKey + ":run";
  const [verification, setVerification] = useState<Verification | null>(() => read(runKey));
  const [outcomes, setOutcomes] = useState<Result[]>([]);
  const [phase, setPhase] = useState<Phase>(() => {
    try { if (localStorage.getItem(doneKey) === "1") return "hidden"; } catch { /* storage may be off */ }
    return verification?.ids ? "awaiting-ack" : "ready";
  });
  const [error, setError] = useState("");
  const pending = useRef(false);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hide = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const save = (value: Verification) => {
    setVerification(value);
    try { localStorage.setItem(runKey, JSON.stringify(value)); } catch { /* storage may be off */ }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (event.source !== window.parent || !pending.current || data?.type !== "signal99:try-once-result" || data.run !== verification?.run) return;
      clearTimeout(timeout.current);
      pending.current = false;
      if (Array.isArray(data.ids) && data.ids.length === 2 && verification) {
        save({ run: verification.run, ids: data.ids });
        setPhase("awaiting-ack");
      } else {
        setError(data.error || "The check could not start. Try again.");
        setPhase("ready");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [verification]);

  useEffect(() => {
    const ids = verification?.ids;
    if (!ids || phase !== "awaiting-ack" || !linkOk) return;
    const controller = new AbortController();
    const update = async () => {
      try {
        const results = await Promise.all(ids.map(async (id): Promise<Result> => {
          const response = await fetch(`/api/signals/${encodeURIComponent(channel)}/${encodeURIComponent(id)}`, { signal: controller.signal });
          if (!response.ok) throw new Error("unavailable");
          return response.json();
        }));
        if (controller.signal.aborted) return;
        setOutcomes(results);
        setError("");
        if (results[0]?.triage?.decision === "DROP" && results[1]?.triage?.decision === "PASS" &&
            results[1].page?.signalId === ids[1] && results[1].page.ackedAt) {
          try { localStorage.setItem(doneKey, "1"); } catch { /* storage may be off */ }
          setPhase("done");
          hide.current = setTimeout(() => setPhase("hidden"), 1400);
        }
      } catch {
        if (!controller.signal.aborted) setError("The results are not available yet. Reconnecting…");
      }
    };
    void update();
    const timer = setInterval(update, 1500);
    return () => { controller.abort(); clearInterval(timer); };
  }, [verification, channel, phase, linkOk, doneKey]);

  useEffect(() => () => { clearTimeout(timeout.current); clearTimeout(hide.current); }, []);

  function start() {
    if (phase === "running" || pending.current) return;
    onAudioGesture();
    setError("");
    setPhase("running");
    timeout.current = setTimeout(() => {
      if (!pending.current) return;
      pending.current = false;
      setError("No answer came back. Try again.");
      setPhase("ready");
    }, 17_000);
    const run = verification?.ids ? crypto.randomUUID() : verification?.run ?? crypto.randomUUID();
    save({ run });
    setOutcomes([]);
    pending.current = true;
    if (window.parent !== window) {
      window.parent.postMessage({ type: "signal99:try-once", run }, "*");
      return;
    }
    pending.current = false;
    clearTimeout(timeout.current);
    setError("Open this panel from the SIGNAL-99 page in Crew to run the check.");
    setPhase("ready");
  }

  if (phase === "hidden") return null;
  return (
    <section className={`crew-first-run crew-first-run-${phase}`} data-testid="crew-first-run-guide" aria-live="polite">
      {phase === "done" ? <p>{words.firstRunDone}</p> : phase === "awaiting-ack" ? <>
        <strong>{words.firstRunTitle}</strong>
        {["Routine update", "Blocker that needs a decision"].map((label, index) => {
          const triage = outcomes[index]?.triage;
          const id = verification?.ids?.[index];
          return <p key={label}>{label} · {triage ? (triage.decision === "DROP" ? "filtered out" : triage.decision === "PASS" ? "sent to you" : "waiting") : "waiting for the result"}
            {triage?.reason ? ` · ${triage.reason}` : ""}
            {triage?.decision === "PENDING" && id && <button type="button" onClick={() => {
              void fetch(`/api/analysis/${encodeURIComponent(channel)}/${encodeURIComponent(id)}/retry`, { method: "POST" })
                .then((response) => { if (!response.ok) setError("This event cannot be retried right now."); })
                .catch(() => setError("The retry did not go through."));
            }}>{words.retry}</button>}
          </p>;
        })}
        {outcomes[1]?.page?.state === "ringing" && <p>{words.firstRunAck}</p>}
        <button type="button" onClick={start} disabled={!linkOk}>{words.firstRunAgain}</button>
        {error && <p role="alert">{error}</p>}
      </> : <>
        <p>{words.firstRunCopy}</p>
        <button type="button" data-testid="try-once-btn" disabled={!linkOk || phase === "running"} onClick={start}>
          {phase === "running" ? words.firstRunRunning : words.firstRunButton}
        </button>
        {error && <p role="alert">{error}</p>}
      </>}
    </section>
  );
}
