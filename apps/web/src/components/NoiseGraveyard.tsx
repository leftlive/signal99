import React, { useState } from "react";
import type { Telegram } from "./PagerUnit";
import { safeEvidenceHref } from "../lib/links";

/** Spec 05 REQ-100: a pending page as shown in the PENDING tab. */
export interface PendingPage {
  signalId: string;
  code: string;
  text: string;
  link?: string;
  state: "ringing" | "acked" | "resolved";
  receivedAt: string;
}

/**
 * A DROPPED signal record from the channel.
 */
export interface DroppedSignal {
  id: string;
  content: string;
  source: string;
  reason: string;
  receivedAt: string;
}

/**
 * NoiseGraveyard props:
 * - dropped: list of DROPPED signals (newest first)
 * - logged: list of LOGGED telegrams (archived via LOG key)
 * - totalSignals: total count of all signals received (for X% calculation)
 */
export interface NoiseGraveyardProps {
  dropped: DroppedSignal[];
  logged: Telegram[];
  totalSignals: number;
  pending?: PendingPage[];
  onDone?: (pageId: string) => void;
}

/**
 * NoiseGraveyard component: DROPPED list (noise) + LOGGED (archived telegrams).
 * 
 * Two tabs:
 * - DROPPED: every DROP signal, newest first, shown in dropped gray (#4B5563)
 * - LOGGED: telegrams archived with LOG key, for end-of-shift review
 * 
 * Live interception counter: N intercepted · X% of signals dropped
 * 
 * Client-side tab state only; no server calls.
 */
export const NoiseGraveyard: React.FC<NoiseGraveyardProps> = ({
  dropped,
  logged,
  totalSignals,
  pending = [],
  onDone,
}) => {
  const [activeTab, setActiveTab] = useState<"pending" | "dropped" | "logged">("pending");

  // Calculate interception stats
  const droppedCount = dropped.length;
  const droppedPercent =
    totalSignals > 0
      ? Math.round((droppedCount / totalSignals) * 100)
      : 0;

  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-[#22252A] pt-4">
      {/* Interception counter */}
      <div className="font-mono text-xs text-[#6B7280]">
        {droppedCount} intercepted · {droppedPercent}% of signals dropped
      </div>

      {/* Tab buttons */}
      <div className="flex gap-1">
        <button
          onClick={() => setActiveTab("pending")}
          data-testid="tab-pending"
          className={`border border-[#22252A] px-3 py-1 font-mono text-xs tracking-widest transition-colors ${
            activeTab === "pending"
              ? "bg-[#14161A] text-[#E6E8EC]"
              : "bg-[#0B0C0E] text-[#6B7280] hover:bg-[#14161A]"
          }`}
        >
          PENDING ({pending.length})
        </button>
        <button
          onClick={() => setActiveTab("dropped")}
          className={`border border-[#22252A] px-3 py-1 font-mono text-xs tracking-widest transition-colors ${
            activeTab === "dropped"
              ? "bg-[#14161A] text-[#E6E8EC]"
              : "bg-[#0B0C0E] text-[#6B7280] hover:bg-[#14161A]"
          }`}
        >
          DROPPED ({droppedCount})
        </button>
        <button
          onClick={() => setActiveTab("logged")}
          className={`border border-[#22252A] px-3 py-1 font-mono text-xs tracking-widest transition-colors ${
            activeTab === "logged"
              ? "bg-[#14161A] text-[#E6E8EC]"
              : "bg-[#0B0C0E] text-[#6B7280] hover:bg-[#14161A]"
          }`}
        >
          LOGGED ({logged.length})
        </button>
      </div>

      {/* Tab content */}
      <div className="max-h-[300px] overflow-y-auto space-y-2">
        {activeTab === "pending" && (
          <>
            {pending.length === 0 ? (
              <p className="font-mono text-xs text-[#6B7280]">Nothing pending.</p>
            ) : (
              <ul className="space-y-2" data-testid="pending-list">
                {pending.map((p) => {
                  const href = safeEvidenceHref(p.link);
                  return (
                    <li
                      key={p.signalId}
                      data-testid="pending-row"
                      className="border border-[#22252A] bg-[#0B0C0E] p-2 font-mono text-xs text-[#E6E8EC]"
                    >
                      <div className="flex justify-between gap-2 text-[10px] text-[#6B7280]">
                        <span className="font-bold text-[#E6E8EC]">[{p.code}]</span>
                        <span>
                          {p.state === "acked" ? "ACKED · STILL PENDING" : "RINGING"} ·{" "}
                          {new Date(p.receivedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="mt-1 break-words">{p.text}</div>
                      <div className="mt-2 flex gap-2">
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="pending-reopen"
                            className="border border-[#22252A] px-2 py-1 text-[10px] tracking-widest text-[#E6E8EC] hover:bg-[#14161A]"
                          >
                            REOPEN
                          </a>
                        )}
                        <button
                          onClick={() => onDone?.(p.signalId)}
                          data-testid="pending-done"
                          className="border border-[#22252A] px-2 py-1 text-[10px] tracking-widest text-[#E6E8EC] hover:bg-[#14161A]"
                          title="Mark handled: ends the page. Acceptance still happens in the PR or the duty CLI."
                        >
                          DONE
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
        {activeTab === "dropped" && (
          <>
            {dropped.length === 0 ? (
              <p className="font-mono text-xs text-[#6B7280]">
                No dropped signals yet.
              </p>
            ) : (
              <ul className="space-y-2">
                {dropped.map((sig) => (
                  <li
                    key={sig.id}
                    className="border border-[#22252A] bg-[#0B0C0E] p-2"
                    style={{ color: "#4B5563" }} // dropped gray
                  >
                    <div className="flex justify-between gap-2 text-[10px]">
                      <span className="font-bold">
                        {sig.source}
                      </span>
                      <span className="text-[9px] opacity-70">
                        {new Date(sig.receivedAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="mt-1 break-words font-mono text-[11px]">
                      {sig.content}
                    </div>
                    <div className="mt-1 font-mono text-[9px] opacity-70">
                      → {sig.reason}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {activeTab === "logged" && (
          <>
            {logged.length === 0 ? (
              <p className="font-mono text-xs text-[#6B7280]">
                No logged telegrams yet.
              </p>
            ) : (
              <ul className="space-y-2">
                {logged.map((telegram, idx) => (
                  <li
                    key={idx}
                    className="border border-[#22252A] bg-[#0B0C0E] p-2 font-mono text-xs"
                    style={{ color: "#6B7280" }}
                  >
                    <div className="flex justify-between gap-2">
                      <span className="font-bold">
                        [{telegram.code}]
                      </span>
                    </div>
                    <div className="mt-1 break-words">
                      {telegram.text}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default NoiseGraveyard;
