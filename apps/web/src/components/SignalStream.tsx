import React from "react";
import { safeEvidenceHref } from "../lib/links";

type TriageStub = {
  decision: string;
  urgency_code: string;
  pager_text: string;
  reason: string;
  triage?: string;
};

type SignalRecord = {
  id: string;
  channelId: string;
  source: string;
  sender: string | null;
  content: string;
  receivedAt: string;
  triage: TriageStub;
  link?: string;
};

export interface SignalStreamProps {
  signals: SignalRecord[];
}

/**
 * Map urgency code to lamp color (hex).
 */
const URGENCY_COLORS: Record<string, string> = {
  "911": "#EF4444", // red
  "404": "#F59E0B", // amber
  "200": "#84CC16", // green
  "001": "#E6E8EC", // white
};

/**
 * SignalStream: displays all signals for the channel (newest first, max 50).
 * Each row shows: decision badge (PASS + code or DROP), content, pager text
 * (when PASS), one-line reason, source, time.
 * PASS rows use code's lamp color; DROP rows use dropped gray (#4B5563).
 *
 * This is a pure view component; App.tsx owns the signals state and SSE.
 */
export const SignalStream: React.FC<SignalStreamProps> = ({ signals }) => {
  if (signals.length === 0) {
    return (
      <p className="font-mono text-sm text-[#6B7280]">
        No signals yet — send a test signal or POST /api/signal/demo.
      </p>
    );
  }

  return (
    <ul className="space-y-3">
      {signals.map((signal) => {
        const isPass = signal.triage.decision === "PASS";
        const badgeColor = isPass
          ? URGENCY_COLORS[signal.triage.urgency_code] || "#E6E8EC"
          : "#4B5563"; // dropped gray

        return (
          <li
            key={signal.id}
            className="border border-[#22252A] bg-[#14161A] p-3 font-mono text-xs leading-relaxed"
          >
            {/* Row 1: Decision badge, content */}
            <div className="flex items-start gap-3">
              <div
                className="mt-0.5 inline-block h-5 w-12 flex-shrink-0 rounded-sm border border-current text-center text-[0.65rem] font-bold leading-5"
                style={{ color: badgeColor, borderColor: badgeColor }}
              >
                {isPass ? `${signal.triage.urgency_code}` : "DROP"}
              </div>
              <div className="flex-1 break-words text-[#E6E8EC]">
                {signal.content}
              </div>
            </div>

            {/* Row 2: Pager text (when PASS), reason, metadata */}
            <div className="mt-2 text-[#6B7280]">
              {isPass && (
                <div className="mb-1 text-[0.7rem]">
                  pager: <span className="text-[#E6E8EC]">{signal.triage.pager_text}</span>
                </div>
              )}
              <div className="text-[0.7rem]">
                reason: <span className="text-[#E6E8EC]">{signal.triage.reason}</span>
              </div>
              {safeEvidenceHref(signal.link) && (
                <div className="text-[0.7rem]">
                  evidence:{" "}
                  <a
                    href={safeEvidenceHref(signal.link)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-all text-[#E6E8EC] underline decoration-[#6B7280]"
                  >
                    {signal.link}
                  </a>
                </div>
              )}
              <div className="mt-1 flex justify-between text-[0.65rem]">
                <span>
                  source: <span className="text-[#E6E8EC]">{signal.source}</span>
                  {signal.sender ? (
                    <>
                      {" "}
                      · sender: <span className="text-[#E6E8EC]">{signal.sender}</span>
                    </>
                  ) : null}
                </span>
                <span>{new Date(signal.receivedAt).toLocaleTimeString()}</span>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
};
