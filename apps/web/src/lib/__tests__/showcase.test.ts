import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  isShowcaseRoute,
  resolveShowcaseChannel,
  SHOWCASE_CHANNEL_STORAGE_KEY,
} from "../showcaseChannel";
import {
  ACT2_TRIAGE_CASES,
  CAMERA,
  CLIENT_SUPPORT_MATRIX,
  COMPARE_DATA,
  DAN_PET_PREVIEW_ACTIONS,
  DESKTOP,
  DIN_CHAT_SCRIPT,
  FLOOD,
  FULL_VIEW,
  HERO_COPY,
  HERO_NOISE_LINES,
  HERO_SIM_PAGES,
  HONEST_DISCLOSURE,
  INSTALL_PROMPT,
  INSTALL_STEPS_CREW,
  LAB_SCENARIOS,
  NAV_LINKS,
  OVERVIEW_COPY,
  PRIVACY_STATEMENT,
  PROTOCOL_SPECS,
  REVIEW_CARDS,
  SAFETY_BOUNDARIES,
  SHIFT_STRATEGIES,
  SHOWCASE_STEPS,
  TELEGRAM_SPEC,
  telegramLine,
  TERMINAL_CHATTER,
  TERMINALS,
  WALKTHROUGH_LABEL,
  WINDOWS,
  resolveCamera,
} from "../showcaseModel";
import { DEMO_SCENARIO_IDS, demoExample } from "../showcaseDemo";
import { sanitizePagerText } from "../../../../server/src/sanitizer";
import { acknowledgeWalkPage, buzzLoop, createCtx, initialScene, PULSE_MS, type SceneState } from "../showcaseScene";
import { idleStage } from "../danMotion";
import { stageGuide } from "../showcaseGuide";
import { cameraTransform } from "../../components/ShowcaseDesktop";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("showcaseChannel", () => {
  it("recognizes /showcase, /showcase/, and ?showcase=1", () => {
    expect(isShowcaseRoute("/showcase", "")).toBe(true);
    expect(isShowcaseRoute("/showcase/", "")).toBe(true);
    expect(isShowcaseRoute("/", "?showcase=1")).toBe(true);
    expect(isShowcaseRoute("/", "")).toBe(false);
    expect(isShowcaseRoute("/pager", "?showcase=1")).toBe(true);
  });

  it("prefers explicit valid URL channel without overwriting localStorage", () => {
    const store = memoryStorage({ [SHOWCASE_CHANNEL_STORAGE_KEY]: "judge-saved1" });
    expect(resolveShowcaseChannel("?channel=custom_01", store)).toBe("custom_01");
    expect(resolveShowcaseChannel("?ch=alt-99", store)).toBe("alt-99");
    expect(store.getItem(SHOWCASE_CHANNEL_STORAGE_KEY)).toBe("judge-saved1");
  });

  it("reuses persisted channel or generates & persists judge-<6 alnum>", () => {
    const empty = memoryStorage();
    const first = resolveShowcaseChannel("", empty, () => 0.25);
    expect(first).toMatch(/^judge-[a-z0-9]{6}$/);
    expect(empty.getItem(SHOWCASE_CHANNEL_STORAGE_KEY)).toBe(first);

    const second = resolveShowcaseChannel("", empty, () => 0.75);
    expect(second).toBe(first);
  });

  it("ignores invalid channel params and falls back to isolated channel", () => {
    const empty = memoryStorage();
    const resolved = resolveShowcaseChannel("?channel=bad/channel!", empty, () => 0.5);
    expect(resolved).toMatch(/^judge-[a-z0-9]{6}$/);
  });
});

describe("showcaseModel compliance, redlines & completeness", () => {
  it("defines 4 walkthrough acts, 3 multi-client terminals, 3 shift detents, and 4 semantic lab scenarios", () => {
    expect(SHOWCASE_STEPS.map(({ label }) => label)).toEqual(["On Duty", "Triage", "Walk Away & Buzz", "Direct Dan"]);
    expect(NAV_LINKS.map((n) => n.label)).toEqual(["Compare", "Walkthrough", "Strategy Lab", "Install"]);
    expect(Object.values(TERMINALS).map((t) => t.title)).toEqual([
      "kiro-cli — worker-auth",
      "claude-code — worker-migrate",
      "codex-cli — ci-checks",
    ]);
    expect(SHIFT_STRATEGIES.map((d) => d.detent)).toEqual(["DEEP", "RELEASE", "ON-CALL"]);
    expect(SHIFT_STRATEGIES.map((d) => d.policyTag)).toEqual(["911 · 404", "911 · 404 · 200", "911 · 404 · 001"]);
    expect(SHIFT_STRATEGIES.every((d) => d.directive.length > 20 && d.note.startsWith(d.detent))).toBe(true);
    expect(LAB_SCENARIOS.map((s) => s.id)).toEqual(["latency-spike", "silent-rewrite", "auth-green", "human-escalation"]);
    expect(HERO_SIM_PAGES.map((p) => p.code)).toEqual(["404", "200", "911"]);
    expect(PROTOCOL_SPECS.map((p) => p.code)).toEqual(["911", "404", "200", "001"]);
    expect(DAN_PET_PREVIEW_ACTIONS.map((a) => a.label)).toEqual(["Coffee", "Wiggle", "Recline", "Sleep", "911"]);
    expect(ACT2_TRIAGE_CASES.map((c) => c.verdict)).toEqual(["DROP", "404 PASS", "404 PASS"]);
    expect(ACT2_TRIAGE_CASES[0].event).toContain("URGENT!!");
    expect(ACT2_TRIAGE_CASES[1].event).toContain("Dry-run passed");
    expect(ACT2_TRIAGE_CASES[1].code).toBe("404");
    expect(telegramLine("404", ACT2_TRIAGE_CASES[1].pagerText!)).toHaveLength(40);
    expect(FLOOD.filter((f) => f.outcome === "DROP").length).toBeGreaterThan(FLOOD.length / 2);
  });

  it("keeps every window inside the desktop", () => {
    for (const [name, r] of Object.entries(WINDOWS)) {
      expect(r.x >= 0 && r.y >= DESKTOP.menubar && r.x + r.w <= DESKTOP.w && r.y + r.h <= DESKTOP.h, name).toBe(true);
    }
  });

  it("enforces pure English copy with zero CJK, zero emoji, and zero forbidden legacy claims", () => {
    const allStrings = JSON.stringify({
      PRIVACY_STATEMENT,
      TELEGRAM_SPEC,
      INSTALL_PROMPT,
      HERO_COPY,
      OVERVIEW_COPY,
      NAV_LINKS,
      WALKTHROUGH_LABEL,
      HONEST_DISCLOSURE,
      HERO_SIM_PAGES,
      HERO_NOISE_LINES,
      COMPARE_DATA,
      SHOWCASE_STEPS,
      TERMINALS,
      TERMINAL_CHATTER,
      FLOOD,
      ACT2_TRIAGE_CASES,
      REVIEW_CARDS,
      DIN_CHAT_SCRIPT,
      SHIFT_STRATEGIES,
      LAB_SCENARIOS,
      DAN_PET_PREVIEW_ACTIONS,
      PROTOCOL_SPECS,
      SAFETY_BOUNDARIES,
      CLIENT_SUPPORT_MATRIX,
          INSTALL_STEPS_CREW,
    });
    expect(allStrings).not.toMatch(/[\u4E00-\u9FFF]/);
    expect(allStrings).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(allStrings).not.toContain("\uF8FF");

    const forbidden = [
      /GEMINI_API_KEY/i,
      /local-fallback/i,
      /signal99-start/i,
      /320\s*[x×]\s*220/i,
      /filters\s+98%/i,
      /all inference stays local/i,
      /09:00/,
      /\b(revolutionary|seamless|game-changing)\b/i,
    ];
    for (const re of forbidden) {
      expect(allStrings).not.toMatch(re);
    }

    expect(PRIVACY_STATEMENT).toContain("keeps events, shift rules and receipts");
    expect(PRIVACY_STATEMENT).toContain("redacted event text to the coding tool you already signed in to");
    expect(PRIVACY_STATEMENT).toContain("no API key");
    expect(HERO_COPY.subtitle).toContain("only when a human decision is needed");
    expect(INSTALL_PROMPT).toContain("skills/signal99");
    expect(INSTALL_PROMPT).toContain("https://github.com/leftlive/signal99");
    expect(allStrings).toContain("Dead-Line Dan");
    expect(allStrings).not.toMatch(/99\.DIN/i);
    expect(allStrings).toContain("signal99-triage");

    const overviewText = JSON.stringify(OVERVIEW_COPY);
    expect(OVERVIEW_COPY.points.map((p) => p.num)).toEqual(["01", "02", "03"]);
    expect(OVERVIEW_COPY.points.map((p) => p.title)).toEqual([
      "AI reads intent. Your personal operator.",
      "One-way pager. Zero chat.",
      "ACK silences. Dan remembers.",
    ]);
    expect(OVERVIEW_COPY.points.map((p) => p.body)).toEqual([
      "A Kiro custom agent triages tasks on demand—keeping you focused, noise-free.",
      "Only 911 outages and 404 blockers buzz your desktop—40 chars max.",
      "Quiet the ring in one tap; it stays pinned until you handle it.",
    ]);
    expect(overviewText).not.toMatch(/\b(zero-tool|subagent|Exchange|TX-01)\b/i);
  });

  it("shows only telegrams the real agent can produce: a separate code plus 1-36 chars of sanitizer-stable pager text", () => {
    const split = (line: string) => ({ code: line.slice(0, 3), text: line.slice(4) });
    const telegrams = [
      ...HERO_SIM_PAGES.map((p) => ({ ...split(p.text), code: p.code })),
      ...Object.values(REVIEW_CARDS).map((c) => ({ ...split(c.telegram), code: c.code })),
      ...PROTOCOL_SPECS.map((p) => ({ ...split(p.telegram), code: p.code })),
      ...ACT2_TRIAGE_CASES.filter((c) => c.pagerText).map((c) => ({ code: c.code as string, text: c.pagerText as string })),
      { ...split(COMPARE_DATA.after.pagerText), code: COMPARE_DATA.after.pagerCode as string },
      ...DEMO_SCENARIO_IDS.flatMap((id) =>
        SHIFT_STRATEGIES.map((shift) => demoExample(id, shift.index)).flatMap((r) =>
          r?.code && r.pagerText ? [{ code: r.code as string, text: r.pagerText }] : [],
        ),
      ),
    ];
    expect(telegrams.length).toBeGreaterThan(10);
    for (const item of telegrams) {
      expect(["911", "404", "200", "001"], item.text).toContain(item.code);
      expect(item.text.length, item.text).toBeGreaterThanOrEqual(1);
      expect(item.text.length, item.text).toBeLessThanOrEqual(36);
      expect(item.text, item.text).toMatch(/^[A-Z0-9 \-/:().]+$/);
      // The server sanitizer must leave the text untouched, as triage.ts requires of a PASS.
      expect(sanitizePagerText(item.text)).toEqual({ ok: true, text: item.text });
      expect(telegramLine(item.code as "911", item.text).length).toBeLessThanOrEqual(40);
    }
    expect(TELEGRAM_SPEC).toContain("1–36");
  });
});

describe("install copy comes from the repo docs", () => {
  const root = (file: string) => readFileSync(new URL(`../../../../../${file}`, import.meta.url), "utf8");

  it("installs the packaged Skill and names only real skill files", () => {
    expect(INSTALL_PROMPT).toContain("signal99-skill.tar.gz from https://github.com/leftlive/signal99/releases");
    for (const file of ["skills/signal99/SKILL.md", "skills/signal99/scripts/install-skill.mjs"]) {
      expect(INSTALL_PROMPT).toContain(file);
      expect(() => readFileSync(new URL(`../../../../../${file}`, import.meta.url))).not.toThrow();
    }
    expect(INSTALL_PROMPT).toContain("scripts/start.mjs start");
    expect(root("skills/signal99/SKILL.md")).toContain("scripts/start.mjs");
    expect(INSTALL_PROMPT).toContain("Kiro CLI, Claude Code or Codex CLI");
  });

  it("lists the same packaged Crew install commands as its README", () => {
    const readme = root("crew-app/README.md");
    const scripts = JSON.parse(root("package.json")).scripts as Record<string, string>;
    const commands = INSTALL_STEPS_CREW.flatMap((step) => (step.command ?? "").split("\n")).filter((line) => line && !line.startsWith("cd ") && !line.startsWith("git clone"));
    expect(commands).toEqual(["tar -xzf signal99-crew.tar.gz", 'kirocrew app install "$PWD/signal99"']);
    for (const command of commands) expect(readme, command).toContain(command);
    expect(scripts["build:crew"]).toBeTruthy();
    expect(INSTALL_STEPS_CREW[0].note).toContain("Kiro Crew 0.14.1");
    expect(INSTALL_STEPS_CREW[0].download).toContain("from Releases");
    expect(INSTALL_STEPS_CREW[3].note).toMatch(/SIGNAL-99 page in Crew.*Chat with Dan, the on-call assistant.*drill.*ACK/);
    expect(INSTALL_STEPS_CREW.map((step) => step.num)).toEqual(["01", "02", "03", "04"]);
  });
});

describe("showcaseDemo offline Strategy Lab examples", () => {
  const outcomes = (id: string) => SHIFT_STRATEGIES.map((shift) => demoExample(id, shift.index)!);

  it("are authored examples for the four preset events across the three shift positions, never a classifier", () => {
    expect(DEMO_SCENARIO_IDS).toEqual(LAB_SCENARIOS.map((s) => s.id));
    expect(SHIFT_STRATEGIES.map((shift) => LAB_SCENARIOS.map(({ id }) => {
      const outcome = demoExample(id, shift.index)!;
      return outcome.decision === "PASS" ? outcome.code : "DROP";
    }))).toEqual([
      ["911", "404", "DROP", "DROP"],
      ["911", "404", "200", "DROP"],
      ["911", "404", "DROP", "001"],
    ]);
    // The lab has no After hours position.
    expect(demoExample("latency-spike", 3)).toBeUndefined();
    // Free text, an unknown event id or a bad shift index yields nothing instead of a keyword guess.
    expect(demoExample("URGENT!! Please rename variable tok before lunch", 0)).toBeUndefined();
    expect(demoExample("silent-rewrite", 9)).toBeUndefined();
    expect(demoExample("anything-else", 0)).toBeUndefined();
  });

  it("carries the semantic reasoning and telegrams the spec calls for", () => {
    const write = demoExample("silent-rewrite", 0)!;
    expect(write).toMatchObject({ code: "404", pagerText: "REWRITE 2.1M EMAILS: CONFIRM", telegram: "404 REWRITE 2.1M EMAILS: CONFIRM" });
    expect(write.reason).toContain("irreversible");
    expect(demoExample("latency-spike", 2)).toMatchObject({ code: "911", telegram: "911 CHECKOUT P99 LATENCY 8X" });
    expect(demoExample("auth-green", 1)).toMatchObject({ code: "200", telegram: "200 AUTH ROLLOUT 48/48 CHECKS GREEN" });
    expect(demoExample("human-escalation", 2)).toMatchObject({ code: "001", pagerText: "JOIN SUPPORT INCIDENT CALL" });
    for (const { id, badge } of LAB_SCENARIOS) {
      for (const outcome of outcomes(id)) {
        if (outcome.decision === "DROP") continue;
        expect(outcome.code).toBe(badge);
        expect(outcome.pagerText).toMatch(/^[A-Z0-9 \-/:().]{1,36}$/);
        expect(outcome.telegram).toBe(`${outcome.code} ${outcome.pagerText}`);
      }
    }
    for (const o of outcomes("silent-rewrite")) expect(o.reason).not.toMatch(/\?/);
  });
});

describe("showcase scene", () => {
  it("frames the camera without exposing space outside the desktop", () => {
    for (const rect of Object.values(CAMERA)) {
      const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(cameraTransform(rect, 1100, 688))!;
      const [tx, ty, s] = [Number(m[1]), Number(m[2]), Number(m[3])];
      expect(tx).toBeLessThanOrEqual(0);
      expect(ty).toBeLessThanOrEqual(0);
      expect(tx + DESKTOP.w * s).toBeGreaterThanOrEqual(1099.5);
      expect(ty + DESKTOP.h * s).toBeGreaterThanOrEqual(687.5);
    }
  });

  it("frames the reasoning and shift close-ups and pulls back when Act 3 pages", () => {
    expect(DESKTOP.w / CAMERA[2].w).toBeCloseTo(1.52);
    expect(CAMERA[3].w).toBeLessThan(DESKTOP.w);
    const s3 = initialScene(3);
    expect(resolveCamera(3, s3)).toEqual(CAMERA[3]);
    expect(resolveCamera(3, { ...s3, pulse: { id: 1, code: "404" } })).toEqual(FULL_VIEW);
    const s4 = initialScene(4);
    expect(DESKTOP.w / resolveCamera(4, s4).w).toBe(1.25);
  });

  it("switches the guide on the same beats as the visible verdict and shift detent", () => {
    const triage = initialScene(2);
    expect(stageGuide(2, { ...triage, triageHighlight: "mig", triageStep: 1 }, idleStage).headline).toBe("A clean dry run");
    for (const [index, [id, headline]] of [
      ["nit", "Style nit · DROP"],
      ["mig", "Production rewrite · 404 PASS"],
      ["perm", "Verified approval · 404 HOOK"],
    ].entries()) {
      const guide = stageGuide(2, { ...triage, triageHighlight: id as "nit" | "mig" | "perm", triageStep: index + 1 }, idleStage);
      expect(guide.headline).toBe(headline);
    }
    const shift = initialScene(4);
    expect(stageGuide(4, shift, idleStage).highlight).toBeUndefined();
    expect(stageGuide(4, { ...shift, shiftPos: 0 }, idleStage).headline).toBe("Shift switched to DEEP · zero approval popups");
  });

  it("waits for the matching Dan result before paging and retains an immediate ACK", async () => {
    vi.useFakeTimers();
    try {
      let state = initialScene(3);
      const beginDan = vi.fn();
      let showResult!: (started: boolean) => void;
      const resolveDan = vi.fn(() => new Promise<boolean>((resolve) => { showResult = resolve; }));
      const { ctx, cancel } = createCtx({
        update: (fn) => (state = fn(state)),
        get: () => state,
        beginDan,
        resolveDan,
        isPaused: () => false,
      });
      const finished = buzzLoop(ctx);
      await vi.advanceTimersByTimeAsync(1520);
      expect(state.minimized).toBe(true);
      expect(resolveDan).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3000);
      expect(resolveDan).toHaveBeenCalledWith(beginDan.mock.calls[0][0].id, "blocked404", true);
      expect(state.pulse).toBeUndefined();
      showResult(true);
      await vi.advanceTimersByTimeAsync(PULSE_MS);
      const page = state.walkPages[0];
      expect(page.state).toBe("ringing");
      state = acknowledgeWalkPage(state);
      expect(acknowledgeWalkPage(state)).toBe(state);
      expect(stageGuide(3, state, idleStage).headline).toBe("Silenced, pinned on Dan's board");
      await vi.runAllTimersAsync();
      await finished;
      expect(state.walkPages).toEqual([{ ...page, state: "acked" }]);
      expect(state.pins.filter(({ id }) => id === "404 MIGRATION")).toHaveLength(1);
      cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a prompt marks terminal waiting, and cancel stops updates", async () => {
    let state: SceneState = initialScene(2);
    const { ctx, cancel } = createCtx({
      update: (fn) => (state = fn(state)),
      get: () => state,
      beginDan: () => {},
      resolveDan: async () => true,
      isPaused: () => false,
    });
    ctx.ask("migrate", "Rewrite 2.1M users.email rows?");
    expect(state.terms.migrate.waiting).toBe(true);
    expect(state.workers.migrate).toBe("wait");
    ctx.print("migrate", "> approved", "reply");
    expect(state.terms.migrate.waiting).toBe(false);
    cancel();
    ctx.print("migrate", "after cancel");
    expect(state.terms.migrate.lines.at(-1)?.text).toBe("> approved");
    await expect(ctx.wait(1)).rejects.toThrow();
  });
});
