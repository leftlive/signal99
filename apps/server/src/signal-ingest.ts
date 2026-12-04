// Signal ingest core for POST /api/signal/:channelId.
// Validation → dedup → triage → sanitizer → store → broadcast.
// Pure of HTTP: the Hono handler does rate limiting and JSON parsing, then
// calls ingestSignal(). Tested directly in __tests__/signal-ingest.test.ts.

import { randomBytes } from "node:crypto";
import { findByDedupKey, getOrCreateChannel, type SignalRecord } from "./store.js";
import { pending, type TriageOutcome, type UrgencyCode } from "./triage.js";
import { evidenceLinkChannelOk } from "./evidence-route.js";
import { sanitizePagerText } from "./sanitizer.js";
import { findPageReceiptByDedupKey } from "./pages.js";
import { enqueue, findAnalysisReceipt, publishSignal } from "./analysis-queue.js";

const VALID_CODES = ["911", "404", "200", "001"] as const;

/** Optional evidence link (spec 04, REQ-74). */
export const LINK_MAX_LEN = 2048;
/** Optional idempotency key (spec 04, REQ-77). */
export const DEDUP_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export type IngestResult =
  | { status: 429; body: { error: "analysis_queue_full"; message: string } }
  | { status: 400; body: { error: "bad_request"; message: string } }
  | {
      status: 202;
      body: {
        id: string;
        channelId: string;
        queued: boolean;
        triage: TriageOutcome;
        duplicate?: true;
      };
    };

/** Returns the normalized link, or an error message. Never throws. */
export function validateLink(raw: unknown): { ok: true; link?: string } | { ok: false; message: string } {
  if (typeof raw === "undefined" || raw === null) return { ok: true };
  if (typeof raw !== "string" || raw.length === 0 || raw.length > LINK_MAX_LEN) {
    return { ok: false, message: `\`link\` must be an absolute http(s) URL of at most ${LINK_MAX_LEN} characters.` };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: "`link` must be an absolute http(s) URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, message: "`link` must use http or https." };
  }
  return { ok: true, link: url.toString() };
}

export function validateDedupKey(raw: unknown): { ok: true; key?: string } | { ok: false; message: string } {
  if (typeof raw === "undefined" || raw === null) return { ok: true };
  if (typeof raw !== "string" || !DEDUP_KEY_RE.test(raw)) {
    return { ok: false, message: "`dedup_key` must match [A-Za-z0-9._:-]{1,128}." };
  }
  return { ok: true, key: raw };
}

function duplicateOf(channelId: string, sig: Pick<SignalRecord, "id" | "triage">): IngestResult {
  return {
    status: 202,
    body: { id: sig.id, channelId, queued: false, triage: sig.triage, duplicate: true },
  };
}

export type Intake = "ordinary" | "operator" | "approval" | "crew" | "session" | "ci" | "crew-watch";

export async function ingestSignal(channelId: string, body: unknown, intake: Intake = "ordinary", demonstration = false, privateEvent?: string): Promise<IngestResult> {
  const operatorPage = intake === "operator" || intake === "approval" || intake === "crew";
  const crewWatch = intake === "crew-watch";
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const bad = (message: string): IngestResult => ({ status: 400, body: { error: "bad_request", message } });

  if (typeof b.source !== "string" || b.source.trim() === "" || b.source.length > 128) return bad("`source` (string) is required.");
  if (typeof b.content !== "string" || b.content.trim() === "" || b.content.length > 4096) return bad("`content` (string) is required.");
  if (typeof b.sender !== "undefined" && (typeof b.sender !== "string" || b.sender.length > 128)) return bad("`sender` must be a string.");
  const link = validateLink(b.link);
  if (!link.ok) return bad(link.message);
  if (intake === "crew" && link.link && new URL(link.link).pathname.startsWith("/evidence/")) {
    return bad("Duty evidence links require the verified Operator workflow.");
  }
  if (link.link && !evidenceLinkChannelOk(link.link, channelId)) {
    return bad("`link` points at another channel's evidence; a signal may only link evidence under /evidence/<its channel>/.");
  }
  const dedup = validateDedupKey(b.dedup_key);
  if (!dedup.ok) return bad(dedup.message);
  if (!demonstration && dedup.key?.startsWith("demo:")) return bad("Reserved demonstration key prefix.");
  if (intake !== "approval" && /^ext:(codex|claude):/.test(dedup.key ?? "")) return bad("Reserved deduplication key prefix.");
  if (intake !== "session" && intake !== "approval" && dedup.key?.startsWith("watch:")) return bad("Reserved session key prefix.");
  if (intake !== "ci" && dedup.key?.startsWith("ci:")) return bad("Reserved CI key prefix.");

  const key = dedup.key && (intake === "crew" ? `crew/${dedup.key}` : dedup.key);

  // urgency_hint: advisory, silently ignored when invalid (spec 03, REQ-52)
  const urgencyHint = VALID_CODES.find((code) => code === b.urgency_hint) ??
    (intake === "crew" && b.urgency_hint === undefined ? "001" : undefined);

  let addressed: TriageOutcome | undefined;
  if (operatorPage) {
    if (!urgencyHint) return bad("An operator page requires a valid urgency_hint.");
    const sanitized = sanitizePagerText(b.content);
    if (!sanitized.ok) return bad("Operator page text is empty after sanitization.");
    addressed = { decision: "PASS", urgency_code: urgencyHint, pager_text: sanitized.text,
      reason: intake === "approval" ? "Verified approval event." : intake === "crew" ? "Authorized Crew page." : "Explicit operator page.",
      mode: "explicit" };
  }
  const ch = getOrCreateChannel(channelId);

  // Pending pages outlive the signal window (REQ-141). Keep REQ-77's
  // window and in-flight checks for signals without a pending page.
  if (key) {
    const receipt = findPageReceiptByDedupKey(channelId, key, operatorPage, crewWatch);
    if (receipt) {
      const { page, signalId } = receipt;
      const triage = receipt.triage ?? {
        decision: "PASS",
        urgency_code: (page?.code ?? "001") as UrgencyCode,
        pager_text: page?.text ?? "",
        reason: "Previously recorded pending page.",
        mode: "recorded",
      };
      console.log(`[dedup] ${signalId} duplicate page key, not re-broadcast`);
      return duplicateOf(channelId, { id: signalId, triage });
    }
    const analysis = !operatorPage && findAnalysisReceipt(channelId, key, crewWatch);
    if (analysis) return duplicateOf(channelId, analysis);
    const stored = findByDedupKey(ch, key, operatorPage, crewWatch);
    if (stored) return duplicateOf(channelId, stored);
  }
  const signal: SignalRecord = {
    id: `sig_${Date.now().toString(36)}_${BigInt("0x" + randomBytes(16).toString("hex"))}`,
    channelId,
    source: b.source,
    sender: (b.sender as string | undefined) ?? null,
    content: b.content,
    receivedAt: new Date().toISOString(),
    triage: addressed ?? pending(),
    urgencyHint,
    delivery: operatorPage ? "explicit" : "ordinary",
  };
  if (demonstration) signal.demonstration = true;
  if (crewWatch) signal.crewWatch = true;
  if (link.link) signal.link = link.link;
  if (key) signal.dedupKey = key;
  if (addressed) await publishSignal(signal);
  else if (!enqueue(signal, ch.directive, ch.active, privateEvent)) {
    return { status: 429, body: { error: "analysis_queue_full", message: "Kiro queue is full. Retry this request later." } };
  }
  return { status: 202, body: { id: signal.id, channelId, queued: true, triage: signal.triage } };
}
