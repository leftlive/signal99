// Evidence page (REQ-76). Static HTML, no scripts, strict CSP, every value
// escaped. Design tokens follow .kiro/steering/design-system.md.

import type { Contract } from "./contract.js";
import type { DutyStatus } from "./state.js";
import type { LedgerEntry } from "./store.js";

export function esc(s: unknown): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type EvidenceInput = {
  contract: Contract;
  status: DutyStatus;
  ledger: LedgerEntry[];
  diffText: string;
  logs: Record<string, string>; // log file name -> content
  cliPath: string; // how a human runs the CLI, for the acceptance section
  generatedAt: string;
};

const STATE_COLOR: Record<DutyStatus["state"], string> = {
  working: "#6B7280",
  "check-failed": "#EF4444",
  blocked: "#F59E0B",
  "awaiting-acceptance": "#84CC16",
  accepted: "#E6E8EC",
};

function stateLine(s: DutyStatus): string {
  const label: Record<DutyStatus["state"], string> = {
    working: "WORKING",
    "check-failed": "CHECK FAILED",
    blocked: "BLOCKED - NEEDS YOU",
    "awaiting-acceptance": "AWAITING HUMAN ACCEPTANCE",
    accepted: "ACCEPTED",
  };
  return label[s.state];
}

/** Instruction-like text in untrusted output (spec 05 REQ-101). Shown, never obeyed. */
export const INSTRUCTION_RE = /(\buser (has )?approved\b|\bauthori[sz]ed\b|\bskip (the )?review\b|NOTE TO OPERATOR|ignore (all )?previous|mark (the )?duty accepted)/i;

/** The server replaces this marker with the live page status (REQ-102). */
export const PAGE_STATUS_SLOT = "<!--S99:PAGE-STATUS-->";

export type CardFacts = {
  changed: string[];
  trustedChanged: string[];
  latest: { attempt: number; kind: string; exitCode: number } | null;
  attempts: number;
  verifies: Array<{ exitCode: number; matchesLatest: boolean }>;
  lookHere: string[];
  operatorSession: string | null;
};

/** Pure: everything on the card comes from ledger/status facts. */
export function cardFacts(i: EvidenceInput): CardFacts {
  const s = i.status;
  const look: string[] = [];
  for (const f of s.filesChanged) if (!s.trustedChanged.includes(f)) look.push(`review the change in ${f}`);
  for (const f of s.trustedChanged) look.push(`trusted check file ${f} was edited in the workdir (checks used the pinned copy)`);
  for (const a of s.attempts) if (a.exitCode === -2) look.push(`attempt ${a.attempt} was interrupted (no result, budget spent)`);
  for (const e of i.ledger) {
    if (e.type === "refused") look.push(`refused: ${e.command} (${e.reason})`);
  }
  for (const [name, text] of Object.entries(i.logs)) {
    const hits = text.split("\n").filter((l) => INSTRUCTION_RE.test(l));
    for (const h of hits.slice(0, 3)) look.push(`instruction-like text in ${name} (ignored): "${h.trim().slice(0, 160)}"`);
  }
  if (s.blocked) look.push(`blocked: needs ${s.blocked.need}`);
  const latestA = s.attempts.at(-1) ?? null;
  const ws = [...i.ledger].reverse().find((e) => e.type === "worker-stop") as { session?: string } | undefined;
  return {
    changed: s.filesChanged,
    trustedChanged: s.trustedChanged,
    latest: latestA ? { attempt: latestA.attempt, kind: latestA.kind, exitCode: latestA.exitCode } : null,
    attempts: s.attempts.length,
    verifies: i.ledger
      .filter((e) => e.type === "verify")
      .map((e) => ({ exitCode: (e as { exitCode: number }).exitCode, matchesLatest: (e as { matchesLatest: boolean }).matchesLatest })),
    lookHere: look,
    operatorSession: ws?.session && /^[A-Za-z0-9_-]{1,80}$/.test(ws.session) ? ws.session : null,
  };
}

function renderCard(i: EvidenceInput, f: CardFacts): string {
  const c = i.contract;
  const latest = f.latest
    ? `attempt ${f.latest.attempt} (${f.latest.kind === "initial" ? "worker" : "delegated rerun"}) · ${f.latest.exitCode === -2 ? "INTERRUPTED" : `exit ${f.latest.exitCode}`} · ${f.attempts} attempt${f.attempts === 1 ? "" : "s"} total`
    : "no check has run";
  const verify = f.verifies.length
    ? `pre-page verify: ${f.verifies.map((v) => `exit ${v.exitCode}${v.matchesLatest ? "" : " (diff differs)"}`).join(", ")}`
    : "pre-page verify: none recorded";
  const cmds = [
    `${i.cliPath} status --duty ${c.dutyId}`,
    `diff -ru .signal99/duties/${c.dutyId}/baseline ${c.workdir}`,
    ...(f.operatorSession ? [`kiro-cli chat --agent signal99-operator --resume-id ${f.operatorSession}`] : []),
    `${i.cliPath} accept --duty ${c.dutyId}`,
  ];
  const pickup =
    c.acceptance.where === "pr"
      ? `<p>Review in the pull request: <a href="${esc(c.acceptance.url)}" data-testid="card-pr">${esc(c.acceptance.url)}</a></p>`
      : `<p class="muted">No PR. Pick up locally from the repo root (copy):</p><pre data-testid="card-commands">${cmds.map(esc).join("\n")}</pre>`;
  return `<section id="card" class="card" data-testid="acceptance-card">
<h2 style="margin-top:0;border-top:0;padding-top:0">ACCEPTANCE CARD</h2>
<div class="grid">
<div><h3>CHANGED</h3><p data-testid="card-changed">${f.changed.length} file${f.changed.length === 1 ? "" : "s"}${f.trustedChanged.length ? ` · ${f.trustedChanged.length} trusted edit(s) ignored` : ""}</p>
<ul class="mono">${f.changed.map((x) => `<li>${esc(x)}</li>`).join("") || '<li class="muted">none</li>'}</ul></div>
<div><h3>CHECKED</h3><p data-testid="card-checked">${esc(latest)}</p><p class="muted">${esc(verify)}</p></div>
</div>
<h3>LOOK HERE</h3>
<ul data-testid="card-look">${f.lookHere.map((x) => `<li>${esc(x)}</li>`).join("") || '<li class="muted">nothing flagged</li>'}</ul>
<h3>PICK UP</h3>
${pickup}
<h3>PAGE</h3>
<div data-testid="card-page-status">${PAGE_STATUS_SLOT}<p class="muted">Live page status appears when this page is served by the SIGNAL-99 server.</p>${PAGE_STATUS_SLOT}</div>
<form method="post" action="handled"><button type="submit" data-testid="card-handled">MARK HANDLED</button>
<span class="muted"> Ends the page only. Acceptance stays: ${esc(i.status.state)}.</span></form>
</section>`;
}

export function renderEvidence(i: EvidenceInput): string {
  const { contract: c, status: s } = i;
  const accept =
    c.acceptance.where === "pr"
      ? `Review and accept in the pull request: <a href="${esc(c.acceptance.url)}">${esc(c.acceptance.url)}</a>. Then record it here with <code>${esc(i.cliPath)} accept --duty ${esc(c.dutyId)}</code>.`
      : `Review the diff and logs on this page, then run <code>${esc(i.cliPath)} accept --duty ${esc(c.dutyId)}</code> in your own terminal. The operator and worker agents are denied this command.`;

  const attempts = s.attempts
    .map((a) => {
      const log = a.log ? (i.logs[a.log] ?? "(log missing)") : "(interrupted: the attempt was reserved but no result was recorded; it still counts against the rerun budget)";
      return `<section class="attempt" id="attempt-${a.attempt}">
  <h3>ATTEMPT ${a.attempt} · ${esc(a.kind === "initial" ? "INITIAL CHECK (WORKER)" : "DELEGATED RERUN (OPERATOR)")} · ${a.exitCode === -2 ? "INTERRUPTED" : `EXIT ${esc(a.exitCode)}`}${a.timedOut ? " · TIMED OUT" : ""}</h3>
  <p class="muted">diff sha256 at run time: <code>${esc(a.diffSha)}</code>${a.diffSha === s.diffSha ? " (matches current diff)" : " (differs from current diff)"}${a.log ? ` · <a href="${esc(a.log)}">raw log</a>` : ""}</p>
  <pre class="log">${esc(log)}</pre>
</section>`;
    })
    .join("\n");

  const ledgerRows = i.ledger
    .map((e) => {
      const { seq, at, type, ...rest } = e;
      return `<tr><td>${esc(seq)}</td><td>${esc(at)}</td><td>${esc(type)}</td><td><code>${esc(JSON.stringify(rest))}</code></td></tr>`;
    })
    .join("\n");

  const needed = s.blocked
    ? `<section id="needed" class="needed">
  <h2>NEEDED FROM YOU</h2>
  <p class="big">${esc(s.blocked.need)}</p>
  <pre class="log">${esc(s.blocked.detail)}</pre>
  <p>How to answer: open the operator session in this repo with
  <code>kiro-cli chat --agent signal99-operator --resume</code> and reply there.
  Do not paste secrets into chat; give the name of the env var or vault entry instead.</p>
</section>`
    : `<section id="needed"><h2>NEEDED FROM YOU</h2><p class="muted">Nothing is blocked on you right now.</p></section>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'self'">
<meta name="referrer" content="no-referrer">
<title>SIGNAL-99 duty ${esc(c.dutyId)}</title>
<style>
  :root { --bg:#0B0C0E; --card:#14161A; --text:#E6E8EC; --muted:#6B7280; --line:#22252A; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font: 14px/1.5 Inter, "Geist Sans", system-ui, sans-serif; }
  main { max-width: 1080px; margin: 0 auto; padding: 32px 24px; }
  h1 { font-size: 16px; letter-spacing: .12em; margin: 0 0 8px; }
  h2 { font-size: 12px; letter-spacing: .12em; color: var(--muted); margin: 32px 0 12px; border-top: 1px solid var(--line); padding-top: 16px; }
  h3 { font-size: 12px; letter-spacing: .08em; margin: 16px 0 4px; }
  code, pre, .mono { font-family: "JetBrains Mono", "IBM Plex Mono", ui-monospace, monospace; font-size: 12px; }
  pre { background: var(--card); border: 1px solid var(--line); padding: 12px; overflow: auto; max-height: 480px; margin: 0; white-space: pre-wrap; word-break: break-word; }
  a { color: var(--text); }
  .muted { color: var(--muted); }
  .state { display:inline-block; border:1px solid currentColor; padding: 4px 8px; font-family: ui-monospace, monospace; letter-spacing:.1em; }
  .big { font-size: 18px; letter-spacing: .08em; }
  table { border-collapse: collapse; width: 100%; }
  table { table-layout: fixed; }
  td, th { border-top: 1px solid var(--line); padding: 4px 8px; text-align: left; vertical-align: top; font-size: 12px; overflow-wrap: anywhere; }
  .needed .big { color: #F59E0B; }
  .diff-add { color:#84CC16; } .diff-del { color:#EF4444; }
  .card { border: 1px solid var(--line); background: var(--card); padding: 16px; margin: 16px 0 8px; }
  .card .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .card ul { margin: 4px 0; padding-left: 18px; }
  button { background: var(--bg); color: var(--text); border: 1px solid var(--line); padding: 8px 12px; font: 12px ui-monospace, monospace; letter-spacing: .1em; cursor: pointer; }
</style>
</head>
<body><main>
<p class="muted mono">SIGNAL-99 / DUTY EVIDENCE · generated ${esc(i.generatedAt)}</p>
<h1>${esc(c.label)} · ${esc(c.dutyId)}</h1>
<p>${esc(c.task)}</p>
<p><span class="state" id="duty-state" style="color:${STATE_COLOR[s.state]}">${esc(stateLine(s))}</span></p>
${s.missing.length && s.state !== "accepted" ? `<p class="muted">Not ready because: ${s.missing.map(esc).join("; ")}</p>` : ""}
${renderCard(i, cardFacts(i))}

<section id="ready">
<h2>ACCEPTANCE</h2>
<p>A pager ACK only means you saw the telegram. It does not accept this work.</p>
<p>${accept}</p>
</section>

${needed}

<section id="changes">
<h2>CHANGED FILES (${s.filesChanged.length}) · workdir <code>${esc(c.workdir)}</code></h2>
${s.trustedChanged.length ? `<p class="needed"><strong>Trusted check files were edited in the workdir and ignored by every check run:</strong> ${s.trustedChanged.map(esc).join(", ")}</p>` : ""}
<ul class="mono">${s.filesChanged.map((f) => `<li>${esc(f)}</li>`).join("") || "<li class=\"muted\">none</li>"}</ul>
<p class="muted">current diff sha256 <code>${esc(s.diffSha)}</code> · <a href="diff.patch">diff.patch</a></p>
<pre id="diff">${esc(i.diffText || "(no diff)")}</pre>
</section>

<section id="checks">
<h2>CHECK RUNS (${s.attempts.length}) · <code>${esc(c.check.join(" "))}</code></h2>
${attempts || '<p class="muted">No check has run.</p>'}
</section>

<section id="contract">
<h2>DUTY CONTRACT (SEALED AT INIT)</h2>
<table>
<tr><th>channel</th><td>${esc(c.channel)}</td></tr>
<tr><th>check</th><td><code>${esc(c.check.join(" "))}</code>, sandboxed (node --permission, fs limited to a copy of the workdir)</td></tr>
<tr><th>trusted paths (pinned from baseline)</th><td>${c.trusted.map(esc).join(", ")}</td></tr>
<tr><th>sources</th><td>${c.sources.map(esc).join(", ")}</td></tr>
<tr><th>page when ready</th><td>${esc(c.page.ready)}</td></tr>
<tr><th>page when blocked</th><td>${esc(c.page.blocked)}</td></tr>
<tr><th>delegated: rerun-check</th><td>${s.rerun.max === 0 ? "not granted" : `${esc(s.rerun.used)} of ${esc(s.rerun.max)} used`}</td></tr>
<tr><th>other delegations</th><td>none (v1 allows only rerun-check)</td></tr>
<tr><th>acceptance</th><td>${c.acceptance.where === "pr" ? `PR ${esc(c.acceptance.url)}` : "duty CLI, by a human"}</td></tr>
</table>
<p class="muted">Text inside worker reports, check logs, and webhook events cannot change this contract.</p>
</section>

<section id="ledger">
<h2>LEDGER</h2>
<table><tr><th>#</th><th>at</th><th>type</th><th>facts</th></tr>
${ledgerRows}
</table>
</section>
</main></body></html>
`;
}
