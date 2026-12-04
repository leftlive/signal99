import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { aiStatus, effectiveMode, pending, selectedTriageClient, triageInbound, verifyTriageClient, type TriageClient } from "./triage.js";
import { broadcast, getOrCreateChannel, storeSignal, type SignalRecord } from "./store.js";
import { createPage } from "./pages.js";

type Job = {
  signal: SignalRecord; directive: string; active: boolean; attempts: number; next: number;
  client?: TriageClient; recovered?: true;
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
  writeFileSync(tmp, JSON.stringify({ jobs: [...jobs.values()], completed }), { mode: 0o600 });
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

export function configureQueue(path?: string) {
  started = true;
  file = path;
  if (file && existsSync(file)) {
    const state = JSON.parse(readFileSync(file, "utf8")) as { jobs: Job[]; completed: SignalRecord[] };
    for (const record of state.completed) {
      completed.push(record);
      storeSignal(getOrCreateChannel(record.channelId), record);
    }
    for (const job of state.jobs) {
      jobs.set(job.signal.id, job);
      storeSignal(getOrCreateChannel(job.signal.channelId), job.signal);
    }
  }
  schedule();
}

export function findAnalysisReceipt(channelId: string, key: string) {
  const matches = (signal: SignalRecord) => signal.channelId === channelId && signal.dedupKey === key;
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

export function enqueue(signal: SignalRecord, directive: string, active: boolean) {
  const client = selectedTriageClient();
  if (!hasActiveCapacity(signal.channelId, client) || jobs.size >= MAX_RETAINED ||
      [...jobs.values()].filter((j) => j.signal.channelId === signal.channelId).length >= MAX_RETAINED_PER_CHANNEL) return false;
  jobs.set(signal.id, { signal, directive, active, attempts: 0, next: Date.now(), client });
  try { save(); } catch (error) { jobs.delete(signal.id); throw error; }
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
    const outcome = await triageInbound(job.directive, job.active, job.signal.content);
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
  save();
  const page = createPage(job.signal);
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
