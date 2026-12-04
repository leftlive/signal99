import { triageClientName, type Health } from "../lib/health";
import React from "react";

export interface HeaderProps {
  channelId: string;
  mode: string;
  /** Spec 05 REQ-107: /api/health, authoritative for the badge. */
  health?: Health | null;
  status: "connecting" | "open" | "error" | "closed";
  lastBeat: string | null;
  soundOn: boolean;
  onToggleSound: () => void;
  hasGestured: boolean;
  pipSupported: boolean;
  onPopOut?: () => void;
}

/**
 * Header component: wordmark, channel id, mode badge, SSE status dot,
 * last-heartbeat time, sound on/off toggle, and POP OUT button.
 *
 * Pure view: receives soundOn, onToggleSound, and hasGestured as props from App.tsx.
 * Sound preference persists in localStorage (managed by parent).
 * Before first user gesture, shows "sound off until first click" hint.
 * POP OUT button is disabled with inline note if Document PiP is unsupported.
 */

export function triageBadge(
  health: Health | null,
  sseMode: string,
) {
  const setup = health?.ai?.setup;
  const client = triageClientName(health?.ai?.client).toUpperCase();
  if (setup) return client + " " + {
    checking: "CHECKING", missing: "NOT INSTALLED", login: "SIGN-IN NEEDED",
    unverified: "UNVERIFIED", ready: "READY", failed: "UNAVAILABLE", restricted: "TOOL-FREE MODE UNVERIFIED",
  }[setup];
  if (health?.ai?.lastOutcome === "unavailable" || health?.ai?.configured === false) return "KIRO UNAVAILABLE";
  return (health?.mode ?? sseMode) === "kiro" ? "KIRO READY" : "KIRO UNVERIFIED";
}

export function Header({
  channelId,
  mode,
  health,
  status,
  lastBeat,
  soundOn,
  onToggleSound,
  hasGestured,
  pipSupported,
  onPopOut,
}: HeaderProps) {
  // SSE status dot color
  const dot =
    status === "open"
      ? "bg-[#84CC16]"
      : status === "connecting"
        ? "bg-[#F59E0B]"
        : "bg-[#EF4444]";

  // Mode badge text
  const modeBadge = triageBadge(health ?? null, mode);

  return (
    <header className="flex items-center justify-between border-b border-[#22252A] px-6 py-3">
      {/* Left: wordmark + channel + mode */}
      <div className="flex items-baseline gap-3">
        <h1 className="text-lg font-bold tracking-widest">SIGNAL-99</h1>
        <span className="font-mono text-xs text-[#6B7280]">
          AI PAGING DESK · CH {channelId.toUpperCase()} ·{" "}
          <span className="text-[#E6E8EC]" data-testid="triage-badge">{modeBadge}</span>
        </span>
      </div>

      {/* Center: SSE status + heartbeat */}
      <div className="flex items-center gap-2 font-mono text-xs text-[#6B7280]">
        <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
        <span>
          SSE{" "}
          <span className="text-[#E6E8EC]">
            {status === "open"
              ? "OPEN"
              : status === "connecting"
                ? "CONNECTING"
                : status === "error"
                  ? "ERROR"
                  : "CLOSED"}
          </span>
        </span>
        {lastBeat && (
          <>
            <span>·</span>
            <span>
              ♥ <span className="text-[#E6E8EC]">{new Date(lastBeat).toLocaleTimeString()}</span>
            </span>
          </>
        )}
      </div>

      {/* Right: sound toggle + POP OUT button */}
      <div className="flex items-center gap-3">
        {/* Sound toggle */}
        <div className="flex items-center gap-2 font-mono text-xs">
          <button
            onClick={onToggleSound}
            className="border border-[#22252A] bg-[#0B0C0E] px-3 py-1 tracking-widest transition-colors hover:bg-[#1c1f24] text-[#E6E8EC]"
            title="Toggle sound on/off"
          >
            [🔊 {soundOn ? "SOUND ON" : "SOUND OFF"}]
          </button>
          {!hasGestured && (
            <span className="text-[#6B7280]">sound off until first click</span>
          )}
        </div>

        {/* POP OUT button */}
        <button
          onClick={onPopOut}
          disabled={!pipSupported}
          className={`border border-[#22252A] bg-[#0B0C0E] px-3 py-1 tracking-widest transition-colors ${
            pipSupported
              ? "text-[#E6E8EC] hover:bg-[#1c1f24] cursor-pointer"
              : "text-[#6B7280] cursor-not-allowed opacity-50"
          }`}
          title={pipSupported ? "Open pager in Picture-in-Picture" : "PiP not supported"}
        >
          [POP OUT ⧉]
        </button>
        {!pipSupported && (
          <span className="font-mono text-xs text-[#6B7280]">PiP not supported</span>
        )}
      </div>
    </header>
  );
}
