import React from "react";
import { safeEvidenceHref } from "../lib/links";
import { telegramDisplay } from "../lib/telegram";

/**
 * Pager state machine states.
 */
export type PagerState = "standby" | "ringing" | "snoozed" | "in-pip";

/**
 * Telegram data: code (911/404/200/001) + uppercase text; `<CODE> <TEXT>` is at most 40 chars.
 */
export interface Telegram {
  code: "911" | "404" | "200" | "001";
  text: string; // ≤36 chars, uppercase ASCII (code + space + text ≤ 40)
  /** Optional evidence link, travels beside the text (spec 04, REQ-74). */
  link?: string;
  /** Server page id (spec 05, REQ-90), so ACK/LOG can POST the transition. */
  pageId?: string;
}

/**
 * PagerUnit props: pure view, no state of its own.
 */
export interface PagerUnitProps {
  telegram: Telegram | null; // null = standby
  pagerState: PagerState;
  onAck?: () => void;
  onSnooze?: () => void;
  onLog?: () => void;
  onElLightToggle?: () => void;
  elLightMode?: "green" | "amber"; // EL LIGHT switch position
  /** Spec 05 REQ-96: standby lines (LINK / OP / PENDING). */
  standbyLines?: string[];
  /** Spec 05 REQ-100: in standby with pending pages, the LCD reopens the newest one. */
  standbyHref?: string | null;
  /** Spec 05: tint the standby lines when the link is lost or the operator is stale. */
  standbyAlert?: "link" | "op" | null;
}

/**
 * Map urgency code to lamp color and label.
 */
const LAMP_COLORS: Record<string, string> = {
  "911": "#EF4444", // red
  "404": "#F59E0B", // amber
  "200": "#84CC16", // green
  "001": "#E6E8EC", // white
};

/**
 * Map urgency code to lamp label.
 */
const LAMP_LABELS: Record<string, string> = {
  "911": "RED",
  "404": "AMBER",
  "200": "GREEN",
  "001": "WHITE",
};

/**
 * PagerUnit component: a pure view of the pager hardware.
 * 
 * Displays:
 * - Silkscreen markings (MODEL S-99 / VHF 152.48MHz)
 * - Dot-matrix LCD (5×7 font, telegram ≤40 chars incl. code, with ghosting lag)
 * - Urgency lamp (colored LED)
 * - EL LIGHT micro-switch (toggles backlight green ↔ amber)
 * - Three physical keys (ACK, SNOOZE, LOG)
 * 
 * No internal state; driven by parent via props.
 */
export const PagerUnit = React.forwardRef<HTMLDivElement, PagerUnitProps>(
  (
    {
      telegram,
      pagerState,
      onAck,
      onSnooze,
      onLog,
      onElLightToggle,
      elLightMode = "green",
      standbyLines,
      standbyHref,
      standbyAlert = null,
    },
    ref,
  ) => {
    // Determine if keys should be enabled based on pager state
    const keysEnabled = pagerState !== "standby" && pagerState !== "in-pip";
    const snoozeDisabled = pagerState === "snoozed";
    const inPip = pagerState === "in-pip";

    // Determine LCD backlight color and background
    let lcdBgColor = "#1A2B1C"; // green standby (off)
    let lcdTextColor = "#6B7280"; // muted text in standby
    let lampLit = false;

    if (telegram && pagerState !== "standby") {
      lampLit = true;
      if (pagerState === "snoozed") {
        // Snoozed: amber backlight
        lcdBgColor = "#2B1F10";
        lcdTextColor = "#F59E0B";
      } else if (elLightMode === "amber") {
        // EL LIGHT switch set to amber
        lcdBgColor = "#2B1F10";
        lcdTextColor = "#F59E0B";
      } else {
        // Default: green backlight
        lcdBgColor = "#1A2B1C";
        lcdTextColor = "#84CC16";
      }
    }

    const lampColor = telegram ? LAMP_COLORS[telegram.code] : "transparent";
    const lampLabel = telegram ? LAMP_LABELS[telegram.code] : "—";

    // Dot-matrix text: either the telegram or standby message
    // pager-protocol: the shown telegram is 5–40 chars including the code.
    const shownTelegram =
      telegram && pagerState !== "standby" ? telegramDisplay(telegram.code, telegram.text) : null;
    const displayText = shownTelegram ?? "STANDBY // FOCUS FIREWALL ACTIVE";
    const inStandby = !shownTelegram;
    const lines = standbyLines && standbyLines.length > 0 ? standbyLines : [displayText];
    const reopenHref = inStandby ? (standbyHref ?? null) : null;
    const standbyBody = (
      <span data-testid="pager-standby" style={{ display: "block", width: "100%" }}>
        {lines.map((l, i) => (
          <span
            key={i}
            data-testid={i === 1 ? "pager-status-line" : undefined}
            style={{
              display: "block",
              marginTop: i === 0 ? 0 : "6px",
              fontSize: i === 0 ? undefined : "10px",
              color: i === 1 && standbyAlert ? (standbyAlert === "link" ? "#EF4444" : "#F59E0B") : undefined,
            }}
          >
            {l}
          </span>
        ))}
      </span>
    );

    // REQ-75: the LCD itself is the link to the evidence when one is attached.
    const evidenceHref = shownTelegram && telegram ? safeEvidenceHref(telegram.link) : null;

    return (
      <div
        ref={ref}
        className="flex flex-col gap-4 rounded-none bg-[#14161A] p-6 border border-[#22252A]"
        style={{
          width: "360px",
          boxShadow:
            telegram && pagerState !== "standby"
              ? "0 0 20px rgba(132, 204, 22, 0.3)"
              : "none",
        }}
      >
        {/* Silkscreen markings header */}
        <div className="flex items-center justify-between">
          <div className="font-mono text-[10px] tracking-widest text-[#6B7280]">
            MODEL S-99 · VHF 152.48MHz
          </div>
          {/* Signal LED indicator (simple circle, lights up when telegram active) */}
          <div
            className="inline-block h-2 w-2 rounded-full transition-all duration-300"
            style={{
              backgroundColor: lampLit ? LAMP_COLORS[telegram?.code || "001"] : "#22252A",
              boxShadow: lampLit ? `0 0 8px ${LAMP_COLORS[telegram?.code || "001"]}` : "none",
            }}
            title="Signal LED"
          />
        </div>

        {/* LCD display area with dot-matrix feel */}
        <div
          className="relative overflow-hidden p-4 font-mono text-xs leading-relaxed transition-colors duration-500"
          style={{
            backgroundColor: lcdBgColor,
            color: lcdTextColor,
            minHeight: "100px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            wordWrap: "break-word",
            letterSpacing: "0.1em",
            /* Simulate dot-matrix grain and slight ghosting via text shadow + opacity */
            textShadow:
              pagerState !== "standby"
                ? "0 0 1px currentColor"
                : "none",
            /* 5×7 dot-matrix font: use Courier New as a system monospace fallback
               since we cannot rely on CDN fonts per steering. */
            fontFamily:
              '"Courier New", "IBM Plex Mono", "JetBrains Mono", monospace',
            fontWeight: 700,
          }}
        >
          {evidenceHref ? (
            <a
              href={evidenceHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="pager-evidence-link"
              title="Open the evidence for this telegram"
              style={{ color: "inherit", textDecoration: "none", display: "block", width: "100%" }}
            >
              {displayText}
              <span
                style={{
                  display: "block",
                  marginTop: "8px",
                  fontSize: "9px",
                  letterSpacing: "0.1em",
                  opacity: 0.7,
                }}
              >
                [ EVIDENCE ]
              </span>
            </a>
          ) : inStandby && reopenHref ? (
            <a
              href={reopenHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="pager-reopen-link"
              title="Reopen the newest pending page's evidence"
              style={{ color: "inherit", textDecoration: "none", display: "block", width: "100%" }}
            >
              {standbyBody}
            </a>
          ) : inStandby ? (
            standbyBody
          ) : (
            displayText
          )}
        </div>

        {/* Urgency lamp and EL LIGHT switch row */}
        <div className="flex items-center justify-between gap-3">
          {/* Urgency lamp label + light */}
          <div className="flex items-center gap-2">
            <div
              className="inline-block h-3 w-3 rounded-full border border-[#22252A] transition-all duration-300"
              style={{
                backgroundColor: lampColor,
                boxShadow: lampLit ? `0 0 10px ${lampColor}` : "none",
              }}
              title={`Urgency lamp: ${lampLabel}`}
            />
            <span className="font-mono text-[9px] tracking-widest text-[#6B7280]">
              {lampLabel} LAMP
            </span>
          </div>

          {/* EL LIGHT micro-switch (toggles backlight color) */}
          <button
            onClick={onElLightToggle}
            disabled={!telegram || pagerState === "standby"}
            className="border border-[#22252A] bg-[#0B0C0E] px-2 py-1 font-mono text-[9px] tracking-widest text-[#6B7280] hover:bg-[#1c1f24] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-[#0B0C0E] transition-colors"
            title="EL LIGHT: toggle backlight color"
          >
            [{elLightMode === "green" ? "●GREEN" : "●AMBER"}]
          </button>
        </div>

        {/* Physical keys: ACK, SNOOZE, LOG */}
        <div className="grid grid-cols-3 gap-2">
          <button
            onClick={onAck}
            disabled={!keysEnabled || inPip}
            className={`border border-[#22252A] bg-[#0B0C0E] py-2 font-mono text-xs font-bold tracking-widest transition-colors ${
              keysEnabled && !inPip
                ? "text-[#E6E8EC] hover:bg-[#1c1f24] active:bg-[#232729] cursor-pointer"
                : "text-[#6B7280] cursor-not-allowed opacity-50"
            }`}
            title="ACK: stop beeper, fade backlight, mark read"
          >
            ACK
          </button>
          <button
            onClick={onSnooze}
            disabled={!keysEnabled || snoozeDisabled || inPip}
            className={`border border-[#22252A] bg-[#0B0C0E] py-2 font-mono text-xs font-bold tracking-widest transition-colors ${
              keysEnabled && !snoozeDisabled && !inPip
                ? "text-[#E6E8EC] hover:bg-[#1c1f24] active:bg-[#232729] cursor-pointer"
                : "text-[#6B7280] cursor-not-allowed opacity-50"
            }`}
            title="SNOOZE: silence 15 min, re-beep later"
          >
            SNOOZE
          </button>
          <button
            onClick={onLog}
            disabled={!keysEnabled || inPip}
            className={`border border-[#22252A] bg-[#0B0C0E] py-2 font-mono text-xs font-bold tracking-widest transition-colors ${
              keysEnabled && !inPip
                ? "text-[#E6E8EC] hover:bg-[#1c1f24] active:bg-[#232729] cursor-pointer"
                : "text-[#6B7280] cursor-not-allowed opacity-50"
            }`}
            title="LOG: archive to later list, return to standby"
          >
            LOG
          </button>
        </div>

        {/* PiP status indicator when in-pip */}
        {inPip && (
          <div className="border border-[#22252A] bg-[#0B0C0E] px-3 py-2 text-center font-mono text-[10px] tracking-widest text-[#6B7280]">
            IN PiP — MIRRORED
          </div>
        )}
      </div>
    );
  },
);

PagerUnit.displayName = "PagerUnit";
