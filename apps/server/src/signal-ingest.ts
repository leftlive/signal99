// Signal ingest core for POST /api/signal/:channelId.
// Validation → dedup → triage → sanitizer → store → broadcast.
// Pure of HTTP: the Hono handler does rate limiting and JSON parsing, then
// calls ingestSignal(). Tested directly in __tests__/signal-ingest.test.ts.

import {
  broadcast,
  findByDedupKey,
  getOrCreateChannel,
  storeSignal,
  type SignalRecord,
} from "./store.js";
import { aiStatus, applyHardSanitizer, effectiveMode, triage, type TriageOutcome } from "./triage.js";
import { evidenceLinkChannelOk } from "./evidence-route.js";
import { createPage, findPendingPageByDedupKey } from "./pages.js";

const VALID_CODES = ["911", "404", "200", "001"];

/** Optional evidence link (spec 04, REQ-74). */
export const LINK_MAX_LEN = 2048;
/** Optional idempotency key (spec 04, REQ-77). */
export const DEDUP_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export type IngestResult =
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

let signalCounter = 0;

function duplicateOf(channelId: string, sig: Pick<SignalRecord, "id" | "triage">): IngestResult {
  return {
    status: 202,
    body: { id: sig.id, channelId, queued: false, triage: sig.triage, duplicate: true },
  };
}

export async function ingestSignal(channelId: string, body: unknown): Promise<IngestResult> {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const bad = (message: string): IngestResult => ({ status: 400, body: { error: "bad_request", message } });

  if (typeof b.source !== "string" || b.source.trim() === "") return bad("`source` (string) is required.");
  if (typeof b.content !== "string" || b.content.trim() === "") return bad("`content` (string) is required.");
  if (typeof b.sender !== "undefined" && typeof b.sender !== "string") return bad("`sender` must be a string.");
  const link = validateLink(b.link);
  if (!link.ok) return bad(link.message);
  if (link.link && !evidenceLinkChannelOk(link.link, channelId)) {
    return bad("`link` points at another channel's evidence; a signal may only link evidence under /evidence/<its channel>/.");
  }
  const dedup = validateDedupKey(b.dedup_key);
  if (!dedup.ok) return bad(dedup.message);

  // urgency_hint: advisory, silently ignored when invalid (spec 03, REQ-52)
  const urgencyHint =
    typeof b.urgency_hint === "string" && VALID_CODES.includes(b.urgency_hint) ? b.urgency_hint : undefined;

  const ch = getOrCreateChannel(channelId);

  // Pending pages outlive the signal window (REQ-141). Keep REQ-77's
  // window and in-flight checks for signals without a pending page.
  if (dedup.key) {
    const pendingPage = findPendingPageByDedupKey(channelId, dedup.key);
    if (pendingPage) {
      const { page } = pendingPage;
      const triage = pendingPage.triage ?? {
        decision: "PASS",
        urgency_code: page.code as TriageOutcome["urgency_code"],
        pager_text: page.text,
        reason: "duplicate of a pending page",
        mode: effectiveMode(),
      };
      console.log(`[dedup] ${page.signalId} duplicate key (pending page), not re-broadcast`);
      return duplicateOf(channelId, { id: page.signalId, triage });
    }
    const stored = findByDedupKey(ch, dedup.key);
    if (stored) {
      console.log(`[dedup] ${stored.id} duplicate key, not re-broadcast`);
      return duplicateOf(channelId, stored);
    }
    const pending = ch.pendingByDedupKey.get(dedup.key);
    if (pending) {
      const sig = await pending;
      console.log(`[dedup] ${sig.id} duplicate key (in flight), not re-broadcast`);
      return duplicateOf(channelId, sig);
    }
  }

  const work = (async (): Promise<SignalRecord> => {
    signalCounter += 1;
    const sigId = `sig_${Date.now().toString(36)}_${signalCounter}`;
    const t0 = Date.now();
    let outcome: TriageOutcome = await triage(ch.directive, b.content as string);
    outcome = applyHardSanitizer(outcome);
    // REQ-21: ids + decision + timing only, never content
    console.log(`[triage] ${sigId} ${outcome.decision} ${outcome.urgency_code} mode=${outcome.mode} ${Date.now() - t0}ms`);
    const signal: SignalRecord = {
      id: sigId,
      channelId,
      source: b.source as string,
      sender: (b.sender as string | undefined) ?? null,
      content: b.content as string,
      receivedAt: new Date().toISOString(),
      triage: outcome,
      urgencyHint,
    };
    // Additive fields only when present, so spec 03 payloads stay identical (REQ-78).
    if (link.link) signal.link = link.link;
    if (dedup.key) signal.dedupKey = dedup.key;
    storeSignal(ch, signal);
    // Spec 05 REQ-90: a PASS signal becomes a page, pending until resolved.
    const page = createPage(signal);
    // REQ-107: carry current health so a live console updates its badge without polling.
    await broadcast(ch, { type: "signal", signal, mode: outcome.mode, health: { mode: effectiveMode(), ai: aiStatus() }, ...(page ? { page } : {}) });
    return signal;
  })();

  if (dedup.key) ch.pendingByDedupKey.set(dedup.key, work);
  try {
    const signal = await work;
    return { status: 202, body: { id: signal.id, channelId, queued: true, triage: signal.triage } };
  } finally {
    if (dedup.key) ch.pendingByDedupKey.delete(dedup.key);
  }
}
