// REQ-86 (reservation + crash recovery) and REQ-88 (single writable active
// workdir, caller identity). Benign fixtures only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../cli.js";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "dist", "cli.js");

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

function init(id: string, w: string, budget = 1): void {
  mkdirSync(join(repo, w), { recursive: true });
  writeFileSync(join(repo, w, "check.cjs"), "process.exit(require('fs').readFileSync('ok.txt','utf8').trim()==='ok'?0:1)");
  writeFileSync(join(repo, w, "ok.txt"), "no\n");
  const r = run([
    "init", "--duty", id, "--label", "T", "--task", "t", "--workdir", w,
    "--check", "node check.cjs", "--channel", "ch", "--source", "s",
    "--page-ready", "immediately", "--page-blocked", "immediately",
    "--delegate", `rerun-check=${budget}`, "--evidence-base", "http://localhost:8799/evidence",
  ]);
  expect(r.code, JSON.stringify(r.body)).toBe(0);
}

const ledger = (id: string) =>
  readFileSync(join(state, "duties", id, "ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "duty-bind-")));
  state = join(repo, ".signal99");
  process.env.SIGNAL99_DUTY_KEY_FILE = join(repo, ".key", "duty.key");
  delete process.env.SIGNAL99_DUTY_CALLER;
  delete process.env.SIGNAL99_DUTY_TOKEN;
});
afterEach(() => {
  delete process.env.SIGNAL99_DUTY_CALLER;
  rmSync(repo, { recursive: true, force: true });
});

describe("single-session lease (REQ-88)", () => {
  it("dispatch opens the lease and moves files; a second duty is refused until release", () => {
    init("bind-a", ".signal99/work/bind-a");
    init("bind-b", ".signal99/work/bind-b");
    const d1 = run(["dispatch", "--duty", "bind-a"]);
    expect(d1.body).toMatchObject({ workdir: ".signal99/active-work", lease: 1 });
    expect(existsSync(join(state, "active-work", "check.cjs"))).toBe(true);
    expect(existsSync(join(state, "work", "bind-a"))).toBe(false);

    writeFileSync(join(state, "active-work", "ok.txt"), "ok\n");
    expect(run(["check", "--duty", "bind-a"]).body.state).toBe("awaiting-acceptance");

    // Switching while bind-a's session may still write is refused; nothing moved.
    const r = run(["dispatch", "--duty", "bind-b"]);
    expect(r.code).toBe(3);
    expect(r.body.message).toMatch(/bind-a still holds the lease/);
    expect(existsSync(join(state, "work", "bind-b", "check.cjs"))).toBe(true);

    // Release: files go home, nothing is writable, then bind-b can be dispatched.
    expect(run(["release", "--duty", "bind-a"]).code).toBe(0);
    expect(existsSync(join(state, "active-work"))).toBe(false);
    expect(existsSync(join(state, "active.json"))).toBe(false);
    expect(readFileSync(join(state, "work", "bind-a", "ok.txt"), "utf8")).toBe("ok\n");
    expect(run(["status", "--duty", "bind-a"]).body.state).toBe("awaiting-acceptance");
    expect(run(["dispatch", "--duty", "bind-b"]).body.lease).toBe(1);
    expect(run(["status", "--duty", "bind-b"]).body.workdir).toBe(".signal99/active-work");
  });

  it("re-dispatching the lease holder is refused (a token is never re-issued); files stay", () => {
    init("bind-c", ".signal99/work/bind-c");
    run(["dispatch", "--duty", "bind-c"]);
    writeFileSync(join(state, "active-work", "x.txt"), "keep\n");
    const r = run(["dispatch", "--duty", "bind-c"]);
    expect(r.code).toBe(3);
    expect(r.body.message).toMatch(/already holds lease 1/);
    expect(readFileSync(join(state, "active-work", "x.txt"), "utf8")).toBe("keep\n");
  });

  it("a released duty cannot be checked; a new lease gets a new number", () => {
    init("bind-d", ".signal99/work/bind-d", 1);
    run(["dispatch", "--duty", "bind-d"]);
    run(["release", "--duty", "bind-d"]);
    expect(run(["check", "--duty", "bind-d"]).body.message).toMatch(/not the dispatched duty/);
    expect(run(["dispatch", "--duty", "bind-d"]).body.lease).toBe(2);
    expect(ledger("bind-d").filter((e) => e.type === "release").map((e) => e.lease)).toEqual([1]);
  });

  it("preconditions are checked before anything moves", () => {
    init("bind-e", ".signal99/work/bind-e");
    rmSync(join(state, "work", "bind-e"), { recursive: true });
    expect(run(["dispatch", "--duty", "bind-e"]).code).toBe(3);
    expect(existsSync(join(state, "active.json"))).toBe(false);
    init("bind-f", ".signal99/work/bind-f");
    mkdirSync(join(state, "active-work"));
    expect(run(["dispatch", "--duty", "bind-f"]).body.message).toMatch(/without a lease/);
    expect(existsSync(join(state, "work", "bind-f", "check.cjs"))).toBe(true);
  });
});

function write(id: string, path: string, content: string, token = process.env.SIGNAL99_DUTY_TOKEN ?? "") {
    const r = spawnSync(process.execPath, [CLI, "write", "--duty", id, "--path", path], {
      cwd: repo,
      input: content,
      encoding: "utf8",
      env: { ...process.env, SIGNAL99_DUTY_TOKEN: token, SIGNAL99_DUTY_CALLER: "worker-mcp" },
    });
  return { code: r.status, body: JSON.parse(r.stdout || "{}") };
}

describe("capability token (REQ-88)", () => {

  it("write and check need the current lease token; release revokes it", () => {
    init("tok-a", ".signal99/work/tok-a");
    const d = run(["dispatch", "--duty", "tok-a"]);
    const tok = d.body.token as string;
    expect(tok).toMatch(/^[0-9a-f]{32}$/);
    expect(readFileSync(join(state, "active.json"), "utf8")).not.toContain(tok); // only its hash is stored
    expect(write("tok-a", "ok.txt", "ok\n").code).toBe(0);
    expect(readFileSync(join(state, "active-work", "ok.txt"), "utf8")).toBe("ok\n");
    expect(write("tok-a", "x.txt", "x", "0".repeat(32)).body.message).toMatch(/revoked lease token/);
    expect(write("tok-a", "../escape.txt", "x").code).toBe(2);
    expect(write("tok-a", ".git/config", "x").code).toBe(2);

    expect(run(["release", "--duty", "tok-a"]).body.token_revoked).toBe(true);
    // The same token after release: write and check are refused.
    expect(write("tok-a", "late.txt", "x", tok).body.message).toMatch(/not the dispatched duty/);
    process.env.SIGNAL99_DUTY_TOKEN = tok;
    expect(run(["check", "--duty", "tok-a"]).code).toBe(3);
    // A new lease issues a new token; the old one does not work on it.
    const d2 = run(["dispatch", "--duty", "tok-a"]);
    expect(d2.body.token).not.toBe(tok);
    expect(write("tok-a", "late.txt", "x", tok).body.message).toMatch(/revoked lease token/);
    const l = ledger("tok-a");
    expect(l.filter((e) => e.type === "write").map((e) => [e.path, e.lease, e.by])).toEqual([["ok.txt", 1, "worker-mcp"]]);
    expect(l.filter((e) => e.type === "refused").length).toBeGreaterThanOrEqual(3);
  });

  it("write boundary: nothing changes outside the lease when a path is refused", () => {
    init("wb-a", ".signal99/work/wb-a");
    const outside = join(repo, "outside");
    mkdirSync(outside);
    // An existing symlink inside the workdir that points outside it.
    symlinkSync(outside, join(state, "work", "wb-a", "link"));
    writeFileSync(join(outside, "real.txt"), "keep\n");
    symlinkSync(join(outside, "real.txt"), join(state, "work", "wb-a", "file-link.txt"));
    run(["dispatch", "--duty", "wb-a"]);
    const before = readdirSync(outside).sort();
    expect(write("wb-a", "link/sub/deep/x.txt", "x").body.message).toMatch(/link is a symlink/);
    expect(write("wb-a", "link/x.txt", "x").body.message).toMatch(/symlink/);
    expect(write("wb-a", "file-link.txt", "x").body.message).toMatch(/symlink/);
    expect(readdirSync(outside).sort()).toEqual(before); // no dir or file created outside
    expect(readFileSync(join(outside, "real.txt"), "utf8")).toBe("keep\n");
    expect(write("wb-a", "src/.GIT/config", "x").code).toBe(2); // reserved name, case-insensitive
    expect(write("wb-a", "check.cjs/x", "x").body.message).toMatch(/not a directory/);
    // Missing intermediate dirs inside the lease are created only after the checks pass.
    expect(write("wb-a", "new/a/b.txt", "ok").code).toBe(0);
    expect(readFileSync(join(state, "active-work", "new", "a", "b.txt"), "utf8")).toBe("ok");
  });

  it("a symlinked leased root or home is refused", () => {
    init("wb-b", ".signal99/work/wb-b");
    run(["dispatch", "--duty", "wb-b"]);
    const real = join(repo, "real-root");
    renameSync(join(state, "active-work"), real);
    symlinkSync(real, join(state, "active-work"));
    expect(write("wb-b", "x.txt", "x").body.message).toMatch(/not a real directory/);
    expect(existsSync(join(real, "x.txt"))).toBe(false);
    init("wb-c", ".signal99/work/wb-c-real");
    // home as symlink
    renameSync(join(state, "work", "wb-c-real"), join(repo, "elsewhere"));
    symlinkSync(join(repo, "elsewhere"), join(state, "work", "wb-c-real"));
    rmSync(join(state, "active-work"));
    renameSync(real, join(state, "work", "wb-b")); // put wb-b back so its lease can be released
    writeFileSync(join(state, "active.json"), "");
    rmSync(join(state, "active.json"));
    expect(run(["dispatch", "--duty", "wb-c"]).body.message).toMatch(/real directory, not a symlink/);
  });

  it("check without a token is refused and recorded", () => {
    init("tok-b", ".signal99/work/tok-b");
    run(["dispatch", "--duty", "tok-b"]);
    delete process.env.SIGNAL99_DUTY_TOKEN;
    const r = run(["check", "--duty", "tok-b"]);
    expect(r.code).toBe(3);
    expect(r.body.message).toMatch(/missing or revoked lease token/);
  });
});

describe("interrupted dispatch / release: directory, lease and ledger commit together (REQ-88)", () => {
  // Simulate a crash at each step by rebuilding the on-disk state the CLI would have left.
  function leaseFile(id: string, st: string, op = "op1", lease = 1) {
    writeFileSync(
      join(state, "active.json"),
      JSON.stringify({ dutyId: id, lease, state: st, home: `.signal99/work/${id}`, op, tokenSha: "x".repeat(64), at: "t" }),
    );
  }
  const events = (id: string, t: string) => ledger(id).filter((e) => e.type === t);

  it("moving, nothing moved → rolled back, no event", () => {
    init("rec-a", ".signal99/work/rec-a");
    leaseFile("rec-a", "moving");
    expect(run(["status", "--duty", "rec-a"]).code).toBe(0);
    expect(existsSync(join(state, "active.json"))).toBe(false);
    expect(events("rec-a", "dispatch")).toHaveLength(0);
  });

  it("moving, files moved, event not yet written → event replayed once, lease active", () => {
    init("rec-b", ".signal99/work/rec-b");
    renameSync(join(state, "work", "rec-b"), join(state, "active-work"));
    leaseFile("rec-b", "moving", "opB", 1);
    run(["status", "--duty", "rec-b"]);
    run(["status", "--duty", "rec-b"]);
    expect(events("rec-b", "dispatch").map((e) => [e.op, e.by, e.lease])).toEqual([["opB", "recovery", 1]]);
    expect(JSON.parse(readFileSync(join(state, "active.json"), "utf8")).state).toBe("active");
  });

  it("releasing, files home, event not yet written → release event replayed once, lease removed", () => {
    init("rec-c", ".signal99/work/rec-c");
    leaseFile("rec-c", "releasing", "opC", 1);
    run(["status", "--duty", "rec-c"]);
    expect(existsSync(join(state, "active.json"))).toBe(false);
    run(["status", "--duty", "rec-c"]);
    expect(events("rec-c", "release").map((e) => [e.op, e.by])).toEqual([["opC", "recovery"]]);
  });

  it("releasing after the event was written → not duplicated", () => {
    init("rec-e", ".signal99/work/rec-e");
    run(["dispatch", "--duty", "rec-e"]);
    run(["release", "--duty", "rec-e"]);
    const op = events("rec-e", "release")[0].op;
    leaseFile("rec-e", "releasing", op, 1); // crash after the event, before deleting the lease
    run(["status", "--duty", "rec-e"]);
    expect(events("rec-e", "release")).toHaveLength(1);
    expect(existsSync(join(state, "active.json"))).toBe(false);
  });

  it("both or neither location → fail closed; unknown state or old format → fail closed", () => {
    init("rec-d", ".signal99/work/rec-d");
    mkdirSync(join(state, "active-work"));
    leaseFile("rec-d", "moving");
    expect(run(["status", "--duty", "rec-d"]).body.message).toMatch(/ambiguous/);
    leaseFile("rec-d", "weird");
    expect(run(["status", "--duty", "rec-d"]).body.message).toMatch(/not a valid lease/);
    writeFileSync(join(state, "active.json"), JSON.stringify({ dutyId: "rec-d", at: "old" }));
    expect(run(["status", "--duty", "rec-d"]).body.message).toMatch(/older format/);
  });

  it("a broken ledger blocks dispatch before anything moves", () => {
    init("rec-f", ".signal99/work/rec-f");
    const f = join(state, "duties", "rec-f", "ledger.jsonl");
    writeFileSync(f, readFileSync(f, "utf8").replace('"type":"init"', '"type":"inIt"'));
    expect(run(["dispatch", "--duty", "rec-f"]).code).toBe(4);
    expect(existsSync(join(state, "active.json"))).toBe(false);
    expect(existsSync(join(state, "work", "rec-f", "check.cjs"))).toBe(true);
  });
});

describe("caller identity (REQ-88)", () => {
  it("records who ran each check and dispatch", () => {
    init("who-a", ".signal99/work/who-a");
    process.env.SIGNAL99_DUTY_CALLER = "operator-mcp";
    run(["dispatch", "--duty", "who-a"]);
    const lz = ledger("who-a").find((e) => e.type === "dispatch");
    expect(lz.lease).toBe(1);
    process.env.SIGNAL99_DUTY_CALLER = "worker-mcp";
    run(["check", "--duty", "who-a"]);
    process.env.SIGNAL99_DUTY_CALLER = "forged-value";
    writeFileSync(join(state, "active-work", "ok.txt"), "still no\n");
    run(["rerun", "--duty", "who-a"]);
    const l = ledger("who-a");
    expect(l.find((e) => e.type === "dispatch").by).toBe("operator-mcp");
    expect(l.filter((e) => e.type === "check").map((e) => e.by)).toEqual(["worker-mcp", "cli"]);
  });
});

describe("reservation and crash recovery (REQ-86)", () => {
  it("a torn final line from a crashed append is dropped and the ledger still verifies", () => {
    init("crash-b", ".signal99/work/crash-b");
    run(["dispatch", "--duty", "crash-b"]);
    appendFileSync(join(state, "duties", "crash-b", "ledger.jsonl"), '{"seq":3,"at":"2026-');
    const s = run(["status", "--duty", "crash-b"]);
    expect(s.code).toBe(0);
    expect(readFileSync(join(state, "duties", "crash-b", "ledger.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("a valid line written before the head (crash between the two writes) rolls the head forward", () => {
    init("crash-c", ".signal99/work/crash-c");
    const head = join(state, "duties", "crash-c", "ledger.head");
    const before = readFileSync(head, "utf8");
    run(["dispatch", "--duty", "crash-c"]); // appends line 2 and moves head
    writeFileSync(head, before); // simulate: line 2 landed, head write did not
    const s = run(["status", "--duty", "crash-c"]);
    expect(s.code).toBe(0);
    expect(JSON.parse(readFileSync(head, "utf8")).seq).toBe(2);
  });

  it("rolling the head back two entries is still a seal error", () => {
    init("crash-d", ".signal99/work/crash-d");
    const head = join(state, "duties", "crash-d", "ledger.head");
    const before = readFileSync(head, "utf8");
    run(["dispatch", "--duty", "crash-d"]);
    run(["check", "--duty", "crash-d"]);
    writeFileSync(head, before);
    expect(run(["status", "--duty", "crash-d"]).code).toBe(4);
  });
});
