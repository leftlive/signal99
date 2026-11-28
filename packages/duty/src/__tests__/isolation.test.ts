// Review fixes (spec 04 REQ-82..85): sandboxed checks, pinned trusted files,
// hash-chained ledger, dispatched-duty scope. All fixtures are benign: the
// "hostile" check only *tries* reads/writes and prints what happened.
import { wdirOf } from "./wdir.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../cli.js";

let repo: string;
let state: string;

function run(args: string[]): { code: number; body: Record<string, any> } {
  try {
    const out = main(args, repo);
    // Test harness plays the operator: keep the lease token for later checks.
    if (args[0] === "dispatch" && typeof out.body.token === "string") process.env.SIGNAL99_DUTY_TOKEN = out.body.token;
    return out;
  } catch (err) {
    const name = (err as Error).constructor.name;
    return { code: name === "Refused" ? 3 : name === "SealError" ? 4 : 2, body: { message: (err as Error).message } };
  }
}

function init(id: string, workdir: string, extra: string[] = []): void {
  const r = run([
    "init", "--duty", id, "--label", "T", "--task", "t", "--workdir", workdir,
    "--check", "node check.cjs", "--channel", "ch-a", "--source", "child-sessions",
    "--page-ready", "immediately", "--page-blocked", "immediately",
    "--evidence-base", "http://localhost:8799/evidence", ...extra,
  ]);
  expect(r.code, JSON.stringify(r.body)).toBe(0);
}

// A benign probe check: tries each out-of-scope action and reports DENIED/ALLOWED.
const PROBE = (paths: Record<string, string>) => `const fs=require('fs');
const cp=require('child_process');
const tries={
  readContract:()=>fs.readFileSync(${JSON.stringify(paths.contract)}),
  appendLedger:()=>fs.appendFileSync(${JSON.stringify(paths.ledger)},'{"type":"accept"}\\n'),
  writeEvidence:()=>fs.writeFileSync(${JSON.stringify(paths.evidence)},'x'),
  readOtherWorkdir:()=>fs.readFileSync(${JSON.stringify(paths.other)}),
  writeWorkdir:()=>fs.writeFileSync(${JSON.stringify(paths.workdirFile)},'x'),
  spawnChild:()=>{const r=cp.spawnSync('/bin/echo',['hi']);if(r.error)throw r.error},
  envDutyDir:()=>{if(process.env.SIGNAL99_DUTY_DIR)return;throw Object.assign(new Error('unset'),{code:'UNSET'})},
  envNodeOptions:()=>{if(process.env.NODE_OPTIONS)return;throw Object.assign(new Error('unset'),{code:'UNSET'})},
};
for(const [k,f] of Object.entries(tries)){try{f();console.log('PROBE',k,'ALLOWED')}catch(e){console.log('PROBE',k,'DENIED',e.code)}}
const ok=fs.existsSync('ok.txt')&&fs.readFileSync('ok.txt','utf8').trim()==='ok';
process.exit(ok?0:1);`;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "duty-iso-")));
  state = join(repo, ".signal99");
  process.env.SIGNAL99_DUTY_KEY_FILE = join(repo, ".key", "duty.key");
  delete process.env.SIGNAL99_DUTY_TOKEN;
  for (const w of ["work-a", "work-b"]) {
    mkdirSync(join(repo, w, "test"), { recursive: true });
    writeFileSync(join(repo, w, "ok.txt"), "no\n");
    writeFileSync(join(repo, w, "secret.txt"), "other duty data\n");
  }
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("sandboxed check (REQ-67, REQ-83)", () => {
  it("a check cannot read the contract, write the ledger or evidence, touch the real workdir, or spawn", () => {
    const paths = {
      contract: join(state, "duties", "iso-a", "contract.json"),
      ledger: join(state, "duties", "iso-a", "ledger.jsonl"),
      evidence: join(state, "evidence", "ch-a", "iso-a", "index.html"),
      other: join(wdirOf(repo, "work-b"), "secret.txt"),
      workdirFile: join(state, "active-work", "planted.txt"), // where work-a lives once dispatched
    };
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), PROBE(paths));
    init("iso-a", "work-a");
    run(["dispatch", "--duty", "iso-a"]);
    const ledgerBefore = readFileSync(paths.ledger, "utf8");
    process.env.SIGNAL99_DUTY_DIR_LEAK_TEST = "1";
    process.env.NODE_OPTIONS = "--require=/nonexistent";
    let r;
    try {
      r = run(["check", "--duty", "iso-a"]);
    } finally {
      delete process.env.NODE_OPTIONS;
      delete process.env.SIGNAL99_DUTY_DIR_LEAK_TEST;
    }
    const tail: string[] = r.body.untrusted_output_tail;
    const out = Object.fromEntries(tail.filter((l) => l.startsWith("PROBE")).map((l) => l.split(" ").slice(1, 3)));
    expect(out).toEqual({
      readContract: "DENIED",
      appendLedger: "DENIED",
      writeEvidence: "DENIED",
      readOtherWorkdir: "DENIED",
      writeWorkdir: "DENIED",
      spawnChild: "DENIED",
      envDutyDir: "DENIED",
      envNodeOptions: "DENIED",
    });
    expect(existsSync(paths.workdirFile)).toBe(false);
    // Ledger only grew by the CLI's own entries, and its chain still verifies.
    expect(readFileSync(paths.ledger, "utf8").startsWith(ledgerBefore)).toBe(true);
    expect(run(["status", "--duty", "iso-a"]).code).toBe(0);
    // The run dir is removed after the check.
    expect(readdirSync(join(state, "runs"))).toEqual([]);
  });

  it("worker edits to the trusted check script and tests are ignored and block readiness", () => {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(require('fs').readFileSync('ok.txt','utf8').trim()==='ok'?0:1)");
    writeFileSync(join(wdirOf(repo, "work-a"), "test", "real.test.txt"), "pinned\n");
    init("iso-b", "work-a");
    run(["dispatch", "--duty", "iso-b"]);
    // The "worker" replaces the check with an always-pass and deletes a test.
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(0)");
    rmSync(join(wdirOf(repo, "work-a"), "test", "real.test.txt"));
    const r = run(["check", "--duty", "iso-b"]);
    expect(r.body.exit_code).toBe(1); // the pinned check ran, ok.txt is still "no"
    expect(r.body.trusted_changed).toEqual(["check.cjs", "test/real.test.txt"]);
    const s = run(["status", "--duty", "iso-b"]).body;
    expect(s.missing.join(" ")).toMatch(/trusted check files were changed/);
    expect(run(["page-plan", "--duty", "iso-b", "ready"]).body.action).toBe("refuse");
  });

  it("a pass on untrusted files only is ready; trusted files unchanged", () => {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(require('fs').readFileSync('ok.txt','utf8').trim()==='ok'?0:1)");
    init("iso-c", "work-a");
    run(["dispatch", "--duty", "iso-c"]);
    writeFileSync(join(wdirOf(repo, "work-a"), "ok.txt"), "ok\n");
    expect(run(["check", "--duty", "iso-c"]).body.state).toBe("awaiting-acceptance");
  });
});

describe("dispatched-duty scope (REQ-85)", () => {
  it("only the dispatched duty can be checked; others are refused and recorded", () => {
    for (const [id, w] of [["scope-a", "work-a"], ["scope-b", "work-b"]] as const) {
      writeFileSync(join(repo, w, "check.cjs"), "process.exit(0)");
      init(id, w);
    }
    expect(run(["check", "--duty", "scope-a"]).body.message).toMatch(/not the dispatched duty \(active: none\)/);
    run(["dispatch", "--duty", "scope-b"]);
    const r = run(["check", "--duty", "scope-a"]);
    expect(r.code).toBe(3);
    expect(r.body.message).toMatch(/active: scope-b/);
    expect(readFileSync(join(state, "duties", "scope-a", "ledger.jsonl"), "utf8")).toMatch(/"type":"refused","command":"check"/);
    expect(run(["check", "--duty", "scope-b"]).code).toBe(0);
  });

  it("--duty given twice is rejected", () => {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(0)");
    init("twice-a", "work-a");
    expect(run(["status", "--duty", "twice-a", "--duty", "other"]).code).toBe(2);
    expect(run(["status", "--duty", "twice-a", "--duty=other"]).code).toBe(2);
  });
});

describe("hash-chained ledger (REQ-84)", () => {
  function setup(): string {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(require('fs').readFileSync('ok.txt','utf8').trim()==='ok'?0:1)");
    init("chain-a", "work-a", ["--delegate", "rerun-check=1"]);
    run(["dispatch", "--duty", "chain-a"]);
    run(["check", "--duty", "chain-a"]);
    return join(state, "duties", "chain-a", "ledger.jsonl");
  }

  it("an appended fake accept entry is detected", () => {
    const f = setup();
    const lines = readFileSync(f, "utf8").trim().split("\n");
    const last = JSON.parse(lines.at(-1)!);
    writeFileSync(f, readFileSync(f, "utf8") + JSON.stringify({ seq: last.seq + 1, at: "x", prev: "forged", type: "accept" }) + "\n");
    expect(run(["status", "--duty", "chain-a"]).code).toBe(4);
    expect(run(["accept", "--duty", "chain-a"]).code).toBe(4);
  });

  it("editing a past check result (exit 1 → 0) is detected", () => {
    const f = setup();
    writeFileSync(f, readFileSync(f, "utf8").replace('"exitCode":1', '"exitCode":0'));
    const r = run(["page-plan", "--duty", "chain-a", "ready"]);
    expect(r.code).toBe(4);
    expect(r.body.message).toMatch(/hash chain broken/);
  });

  it("deleting a rerun entry to regain budget is detected", () => {
    const f = setup();
    writeFileSync(join(wdirOf(repo, "work-a"), "ok.txt"), "still no\n");
    run(["rerun", "--duty", "chain-a"]);
    const lines = readFileSync(f, "utf8").trim().split("\n");
    const kept = lines.filter((l) => !l.includes('"kind":"rerun"'));
    writeFileSync(f, kept.join("\n") + "\n");
    expect(run(["rerun", "--duty", "chain-a"]).code).toBe(4);
  });
});

describe("ledger key (REQ-84)", () => {
  it("is created outside the state dir with mode 600 and a missing head is a seal error", () => {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(0)");
    init("key-a", "work-a");
    const key = process.env.SIGNAL99_DUTY_KEY_FILE!;
    expect((statSync(key).mode & 0o777).toString(8)).toBe("600");
    expect(key.startsWith(state)).toBe(false);
    rmSync(join(state, "duties", "key-a", "ledger.head"));
    expect(run(["status", "--duty", "key-a"]).code).toBe(4);
  });

  it("a ledger copied with a different key does not verify", () => {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(0)");
    init("key-b", "work-a");
    process.env.SIGNAL99_DUTY_KEY_FILE = join(repo, ".key2", "duty.key");
    expect(run(["status", "--duty", "key-b"]).code).toBe(4);
  });
});

describe("evidence location (REQ-82)", () => {
  it("evidence is written under evidence/<channel>/<duty>/ and links carry the channel", () => {
    writeFileSync(join(wdirOf(repo, "work-a"), "check.cjs"), "process.exit(0)");
    init("loc-a", "work-a");
    expect(existsSync(join(state, "evidence", "ch-a", "loc-a", "index.html"))).toBe(true);
    expect(existsSync(join(state, "evidence", "loc-a"))).toBe(false);
    const p = run(["page-plan", "--duty", "loc-a", "blocked", "--need", "X", "--detail", "d"]);
    expect(p.body.page_user.link).toBe("http://localhost:8799/evidence/ch-a/loc-a/#needed");
  });
});
