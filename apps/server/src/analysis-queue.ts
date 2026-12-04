import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { aiStatus, effectiveMode, pending, selectedTriageClient, triageInbound, verifyTriageClient, type TriageClient } from "./triage.js";
import { broadcast, getOrCreateChannel, storeSignal, type SignalRecord } from "./store.js";
import { createPage } from "./pages.js";
import { crewSessionVerdict, isCrewSession, restoreCrewSessionSignal, WAIT_ENDED_NOTE } from "./crew-session-signal.js";
export { WAIT_ENDED_NOTE } from "./crew-session-signal.js";

type Job = {
  signal: SignalRecord; directive: string; active: boolean; attempts: number; next: number;
  client?: TriageClient; recovered?: true; privateEvent?: string;
};
const jobs = new Map<string, Job>();
const running = new Set<string>();
const MAX_JOBS = 256;
const MAX_PER_CHANNEL = 24;
const MAX_RETAINED = MAX_JOBS * 2;
const MAX_RETAINED_PER_CHANNEL = MAX_PER_CHANNEL * 2;
const MAX_ATTEMPTS = 3;
const completed: SignalRecord[] = [];
let file: string | undefined;
let started = false;
let timer: NodeJS.Timeout | undefined;
let nextRecoveryProbe = 0;
let deliveryAllowed = (_signal: SignalRecord) => true;

export function setAnalysisDeliveryGuard(guard: (signal: SignalRecord) => boolean) {
  deliveryAllowed = guard;
}

/**
 * Asked when a PASS verdict arrives, before the page is created. Returns false
 * when the event it judged is already over (a Crew session that stopped waiting
 * while triage ran), so the verdict is recorded without paging.
 */
type PageGate = (signal: SignalRecord) => boolean;
let pageGate: PageGate = () => true;
export function setPageGate(gate: PageGate) { pageGate = gate; }
const CREW_CONTEXT_TTL_MS = 120_000;

function eligible(job: Job, client: TriageClient) {
  return job.signal.triage.decision !== "PENDING" ||
    ((!job.client || job.client === client) && job.attempts < MAX_ATTEMPTS);
}

function hasActiveCapacity(channelId: string, client: TriageClient) {
  const active = [...jobs.values()].filter((job) => eligible(job, client) || running.has(job.signal.id));
  return active.length < MAX_JOBS && active.filter((job) => job.signal.channelId === channelId).length < MAX_PER_CHANNEL;
}

function save() {
  if (!file) return;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ jobs: [...jobs.values()].map(({ privateEvent, ...job }) => job), completed }), { mode: 0o600 });
  renameSync(tmp, file);
}

function announce(signal: SignalRecord, page = createPage(signal)) {
  return broadcast(getOrCreateChannel(signal.channelId), {
    type: "signal", signal, health: { mode: effectiveMode(), ai: aiStatus() }, ...(page ? { page } : {}),
  });
}

export async function publishSignal(signal: SignalRecord) {
  const page = createPage(signal);
  storeSignal(getOrCreateChannel(signal.channelId), signal);
  void announce(signal, page);
}

export function configureQueue(path?: string, legacyKey: (channelId: string, signalId: string) => string | undefined = () => undefined) {
  started = true;
  file = path;
  if (file && existsSync(file)) {
    const state = JSON.parse(readFileSync(file, "utf8")) as { jobs: Job[]; completed: SignalRecord[] };
    let migrated = false;
    for (const saved of state.completed) {
      const record = restoreCrewSessionSignal(saved, legacyKey(saved.channelId, saved.id));
      migrated ||= record.crewWatch !== saved.crewWatch || record.content !== saved.content || record.triage.reason !== saved.triage.reason ||
        record.triage.pager_text !== saved.triage.pager_text;
      completed.push(record);
      storeSignal(getOrCreateChannel(record.channelId), record);
    }
    for (const { privateEvent, ...job } of state.jobs) {
      const saved = job.signal;
      job.signal = restoreCrewSessionSignal(saved, legacyKey(saved.channelId, saved.id));
      migrated ||= privateEvent !== undefined || job.signal.crewWatch !== saved.crewWatch || job.signal.content !== saved.content ||
        job.signal.triage.reason !== saved.triage.reason || job.signal.triage.pager_text !== saved.triage.pager_text;
      jobs.set(job.signal.id, job);
      storeSignal(getOrCreateChannel(job.signal.channelId), job.signal);
    }
    if (migrated) save();
  }
  schedule();
}

export function findAnalysisReceipt(channelId: string, key: string, crewWatch = false) {
  const matches = (signal: SignalRecord) => signal.channelId === channelId && signal.dedupKey === key &&
    (signal.crewWatch === true) === crewWatch;
  return [...jobs.values()].find(({ signal }) => matches(signal))?.signal ?? completed.find(matches);
}

export function readQueuedSignal(channelId: string, id: string) {
  const signal = jobs.get(id)?.signal ?? completed.find((entry) => entry.channelId === channelId && entry.id === id);
  return signal?.channelId === channelId ? signal : undefined;
}

export function retryJob(channelId: string, id: string) {
  const job = jobs.get(id);
  if (!job || job.signal.channelId !== channelId || job.signal.triage.decision !== "PENDING") return false;
  const client = selectedTriageClient();
  if (running.has(id) || eligible(job, client)) return true;
  if (!hasActiveCapacity(channelId, client)) return false;
  const previous = { ...job };
  job.attempts = 0;
  job.client = client;
  delete job.recovered;
  job.next = Date.now();
  job.signal = { ...job.signal, triage: pending("Retry queued · waiting for the selected triage client") };
  try { save(); } catch (error) { Object.assign(job, previous); throw error; }
  storeSignal(getOrCreateChannel(channelId), job.signal);
  void announce(job.signal, null);
  schedule();
  return true;
}

export function enqueue(signal: SignalRecord, directive: string, active: boolean, privateEvent?: string) {
  const client = selectedTriageClient();
  if (!hasActiveCapacity(signal.channelId, client) || jobs.size >= MAX_RETAINED ||
      [...jobs.values()].filter((j) => j.signal.channelId === signal.channelId).length >= MAX_RETAINED_PER_CHANNEL) return false;
  const job: Job = { signal, directive, active, attempts: 0, next: Date.now(), client };
  jobs.set(signal.id, job);
  try { save(); } catch (error) { jobs.delete(signal.id); throw error; }
  if (privateEvent && isCrewSession(signal)) {
    job.privateEvent = privateEvent;
    setTimeout(() => { delete job.privateEvent; }, CREW_CONTEXT_TTL_MS).unref();
  }
  storeSignal(getOrCreateChannel(signal.channelId), signal);
  void announce(signal, null);
  schedule();
  return true;
}

export async function recoverAnalysis() {
  const client = selectedTriageClient();
  const label = { kiro: "Kiro", claude: "Claude Code", codex: "Codex CLI" }[client];
  const pausedReason = "Triage client changed · retry available";
  for (const job of jobs.values()) {
    if (!job.client || job.client === client || running.has(job.signal.id) ||
        job.signal.triage.decision !== "PENDING" || job.signal.triage.reason === pausedReason) continue;
    const previous = job.signal;
    job.signal = { ...previous, triage: pending(pausedReason) };
    try { save(); } catch (error) { job.signal = previous; throw error; }
    storeSignal(getOrCreateChannel(job.signal.channelId), job.signal);
    void announce(job.signal, null);
  }
  const recoverable = [...jobs.values()].filter((job) =>
    !running.has(job.signal.id) && !job.recovered && job.attempts >= MAX_ATTEMPTS &&
    job.signal.triage.decision === "PENDING" && (!job.client || job.client === client) &&
    job.signal.triage.reason.startsWith(label + " ") &&
    !job.signal.triage.reason.includes("reply failed validation"));
  if (recoverable.length && effectiveMode() !== client && Date.now() >= nextRecoveryProbe) {
    nextRecoveryProbe = Date.now() + 30_000;
    await verifyTriageClient();
  }
  if (effectiveMode() === client) {
    for (const job of recoverable) {
      if (!hasActiveCapacity(job.signal.channelId, client) || jobs.get(job.signal.id) !== job ||
          running.has(job.signal.id) || job.attempts < MAX_ATTEMPTS) continue;
      const previous = { ...job };
      job.client = client;
      job.recovered = true;
      job.attempts = 0;
      job.next = Date.now();
      job.signal = { ...job.signal, triage: pending("Client recovered · retry queued") };
      try { save(); } catch (error) { Object.assign(job, previous); throw error; }
      storeSignal(getOrCreateChannel(job.signal.channelId), job.signal);
      void announce(job.signal, null);
    }
  }
  schedule();
}

function schedule() {
  if (!started) return;
  clearTimeout(timer);
  const client = selectedTriageClient();
  const next = Math.min(...[...jobs.values()]
    .filter((j) => !running.has(j.signal.id) && eligible(j, client))
    .map((j) => j.next));
  if (running.size < 2 && Number.isFinite(next)) {
    timer = setTimeout(drain, Math.max(0, next - Date.now()));
    timer.unref();
  }
}

function drain() {
  const client = selectedTriageClient();
  for (const job of jobs.values()) {
    if (running.size >= 2) break;
    if (running.has(job.signal.id) || job.next > Date.now() ||
        !eligible(job, client)) continue;
    running.add(job.signal.id);
    void processJob(job).catch(() => {
      // Keep the original job and retry persistence without reclassifying an accepted result.
      job.next = Date.now() + 30_000;
      console.error("[triage] could not persist analysis or page state");
    }).finally(() => {
      running.delete(job.signal.id);
      schedule();
    });
  }
  schedule();
}

async function processJob(job: Job) {
  if (job.signal.triage.decision === "PENDING") {
    job.client ??= selectedTriageClient();
    let outcome = await triageInbound(job.directive, job.active, job.privateEvent ?? job.signal.content);
    if (isCrewSession(job.signal)) outcome = crewSessionVerdict(outcome);
    if (outcome.decision !== "PENDING") delete job.privateEvent;
    job.attempts++;
    job.next = Date.now() + (job.attempts === 1 ? 5_000 : 30_000);
    if (outcome.decision === "PENDING") {
      outcome.reason += job.attempts < MAX_ATTEMPTS ? " · retry scheduled" : " · retry available";
    }
    job.signal = { ...job.signal, triage: outcome };
    save();
    if (outcome.decision === "PENDING") {
      storeSignal(getOrCreateChannel(job.signal.channelId), job.signal);
      void announce(job.signal, null);
      return;
    }
  }
  if (job.signal.triage.decision === "PASS" && !job.signal.triage.reason.endsWith(WAIT_ENDED_NOTE) && !pageGate(job.signal)) {
    job.signal = { ...job.signal, triage: { ...job.signal.triage, reason: job.signal.triage.reason + WAIT_ENDED_NOTE } };
  }
  save();
  const page = job.signal.triage.reason.endsWith(WAIT_ENDED_NOTE) || !deliveryAllowed(job.signal) ? null : createPage(job.signal);
  storeSignal(getOrCreateChannel(job.signal.channelId), job.signal);
  jobs.delete(job.signal.id);
  completed.push(job.signal);
  const oldest = completed.length > 256 ? completed.shift() : undefined;
  try { save(); } catch (error) {
    jobs.set(job.signal.id, job);
    completed.pop();
    if (oldest) completed.unshift(oldest);
    throw error;
  }
  void announce(job.signal, page);
}
