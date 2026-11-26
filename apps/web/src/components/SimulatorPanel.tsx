import { useState, useEffect } from "react";

interface SimulatorPanelProps {
  channelId: string;
}

type SimulatorState = "idle" | "running" | "in-flight" | "rate-limited";

/**
 * Chaos Simulator panel: RUN CHAOS button, progress state, 2-runs/min limit note,
 * and 429 rate-limit inline text.
 *
 * State machine:
 * - idle: button ready
 * - running: POST in flight (button shows "running…", disabled)
 * - in-flight: 202 received, 18-second run countdown active
 *              (button shows countdown "RUNNING… XXs", disabled)
 * - rate-limited: 429 received, cooldown countdown active
 *                 (button shows "RUN CHAOS…", disabled, inline error text)
 */
export function SimulatorPanel({ channelId }: SimulatorPanelProps) {
  const [state, setState] = useState<SimulatorState>("idle");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [countdownRemaining, setCountdownRemaining] = useState<number>(0);

  // Unified countdown timer for both run progress (18s) and rate-limit cooldown
  useEffect(() => {
    if (countdownRemaining <= 0) return;

    const timer = setInterval(() => {
      setCountdownRemaining((prev) => {
        const next = prev - 1;
        if (next <= 0) {
          setState("idle");
          setErrorMessage("");
        }
        return next;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [countdownRemaining]);

  async function handleRunChaos() {
    setState("running");
    setErrorMessage("");

    try {
      const res = await fetch(`/api/simulate/${channelId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      if (res.status === 429) {
        // Rate limited: extract retry-after if available, default to 60s
        const body = (await res.json()) as {
          error?: string;
          retryAfterSec?: number;
        };
        const retryAfter = body.retryAfterSec ?? 60;
        setState("rate-limited");
        setErrorMessage(`rate limited — try again in ${retryAfter}s`);
        setCountdownRemaining(retryAfter);
        return;
      }

      if (!res.ok) {
        const body = (await res.json()) as { error?: string; message?: string };
        throw new Error(
          body.message ?? body.error ?? `HTTP ${res.status}`
        );
      }

      // Success: 202 received, simulator is now running on the server for 18 seconds
      setState("in-flight");
      setCountdownRemaining(18);
      setErrorMessage("");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setState("idle");
      setErrorMessage(`simulator failed: ${message}`);
    }
  }

  const isDisabled = state === "running" || state === "in-flight" || state === "rate-limited";
  const buttonText = (() => {
    if (state === "running") return "running…";
    if (state === "in-flight") return `RUNNING… ${countdownRemaining}s`;
    return "RUN CHAOS — 18 SECONDS · 15–20 SIGNALS";
  })();

  return (
    <div className="mb-6">
      <h3 className="mb-2 text-xs font-bold tracking-widest text-[#6B7280]">
        CHAOS SIMULATOR
      </h3>
      <button
        onClick={handleRunChaos}
        disabled={isDisabled}
        className="mb-2 w-full border border-[#22252A] bg-[#14161A] px-4 py-3 font-mono text-sm font-bold tracking-wide hover:bg-[#1c1f24] disabled:opacity-50"
      >
        {buttonText}
      </button>
      <p className="font-mono text-xs text-[#6B7280]">2 runs/min limit</p>
      {errorMessage && (
        <p className="mt-2 font-mono text-xs text-[#6B7280]">{errorMessage}</p>
      )}
    </div>
  );
}

