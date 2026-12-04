import { useRef, useState } from "react";
import PagerD1 from "./PagerD1";
import * as audio from "../lib/audio";
import { HERO_NOISE_LINES, HERO_SIM_PAGES, TERMINAL_CHATTER, type UrgencyCode } from "../lib/showcaseModel";

const logWorkers = ["auth", "ci", "migrate", "auth"] as const;
const logIndents = ["", "   ", " ", "      ", "", "  "];
const heroLogGroups = logWorkers.map((worker, group) => {
  const noise = HERO_NOISE_LINES.filter((_, index) => index % logWorkers.length === group);
  const prompt = { auth: "kiro", ci: "codex", migrate: "claude" }[worker];
  const chatter = TERMINAL_CHATTER[worker].map((line) => `${prompt}> ${line.trim()}`);
  return [...noise, ...chatter].map((line, index) => logIndents[(index + group) % logIndents.length] + line).join("\n");
});

interface HeroPage {
  id: number;
  code: UrgencyCode;
  text: string;
  source: string;
  state: "ringing" | "acked" | "snoozed";
}

export default function ShowcaseHero() {
  const [pages, setPages] = useState<HeroPage[]>([]);
  const [cursor, setCursor] = useState(0);
  const [simIndex, setSimIndex] = useState(0);
  const [lastAction, setLastAction] = useState("");
  const seqRef = useRef(1);

  const current = pages[cursor];
  const ringing = current?.state === "ringing";
  const lcdMode: "off" | "lit" | "amber" = !current
    ? "off"
    : current.code === "200" || current.code === "001"
      ? "lit"
      : "amber";

  function simulateIncoming() {
    const spec = HERO_SIM_PAGES[simIndex % HERO_SIM_PAGES.length];
    const id = seqRef.current++;
    audio.unlock();
    audio.beep(spec.code);
    const nextPage: HeroPage = {
      id,
      code: spec.code,
      text: spec.text,
      source: spec.source,
      state: "ringing",
    };
    setPages((prev) => [nextPage, ...prev].slice(0, 6));
    setCursor(0);
    setSimIndex((n) => (n + 1) % HERO_SIM_PAGES.length);
  }

  function onAck() {
    if (!current || current.state !== "ringing") return;
    audio.unlock();
    audio.click();
    setPages((prev) => prev.map((p) => (p.id === current.id ? { ...p, state: "acked" } : p)));
    setLastAction(`ACKED ${current.code}. Still pending.`);
  }

  function onSnooze() {
    if (!current || current.state !== "ringing") return;
    audio.unlock();
    audio.click();
    setPages((prev) => prev.map((p) => (p.id === current.id ? { ...p, state: "snoozed" } : p)));
    setLastAction(`Snoozed ${current.code}`);
  }

  function onLog() {
    if (!current) return;
    audio.unlock();
    audio.click();
    const removed = current;
    setPages((prev) => {
      const next = prev.filter((p) => p.id !== removed.id);
      setCursor((c) => (next.length === 0 ? 0 : Math.min(c, next.length - 1)));
      return next;
    });
    setLastAction(`Removed ${removed.code} from the demo queue`);
  }

  function browse(delta: number) {
    if (pages.length < 2) return;
    audio.unlock();
    audio.click();
    setCursor((c) => (c + delta + pages.length) % pages.length);
  }

  const stateText = !current
    ? "NO PENDING PAGES"
    : current.state === "acked"
      ? "ACKED - PENDING"
      : current.state === "snoozed"
        ? "SNOOZED"
        : "RINGING";

  return (
    <section className="sc-hero" id="top" aria-labelledby="hero-title" data-testid="showcase-hero">
      <div className="sc-hero-log-wall" data-testid="hero-log-wall" aria-hidden="true" inert>
        {heroLogGroups.map((lines) => (
          <div className="sc-hero-log-group" key={lines}>
            <span className="sc-hero-log-feed" data-lines={lines} />
          </div>
        ))}
      </div>
      <div className="sc-container sc-hero-inner">
        <div className="sc-hero-copy">
          <p className="sc-hero-contest" data-testid="hero-contest">
            <span className="sc-hero-contest-name">SIGNAL-99</span>
            <span className="sc-hero-contest-entry">Kiroween 2026 entry · Resurrection category</span>
          </p>
          <h1 id="hero-title" className="sc-h1">Hand off the shift. Walk away.</h1>
          <p className="sc-hero-sub">A Kiro custom subagent triages your agent noise by intent — paging your desktop only when a real decision matters.</p>
          <div className="sc-hero-actions">
            <button type="button" className="sc-btn sc-btn--primary" onClick={simulateIncoming} data-testid="hero-sim-btn">
              Send a test page
            </button>
            <a className="sc-btn sc-btn--ghost" href="#walkthrough" data-testid="hero-watch-cta">
              Watch the walkthrough
            </a>
          </div>
        </div>
        <div className="sc-hero-stage">
          <div className="sc-hero-pager" data-alert-code={current?.code ?? "none"} data-ringing={ringing || undefined} data-testid="hero-pager">
            <PagerD1
              mode={lcdMode}
              ringing={ringing}
              link={{ label: "DEMO", tone: "ok" }}
              operator={{
                label: current?.code ?? "D1",
                tone: current?.code === "911" ? "red" : current?.code === "404" ? "warn" : "ok",
              }}
              lcd={{ "data-code": current?.code }}
              text={current?.text ?? "STANDBY"}
              state={stateText}
              position={current ? `${cursor + 1}/${pages.length}` : undefined}
              pending={`PENDING ${pages.length}`}
              evidence={current && <span className="rx-btn ev off">{current.source.toUpperCase()}</span>}
              actions={{
                prev: pages.length > 1 ? () => browse(-1) : undefined,
                next: pages.length > 1 ? () => browse(1) : undefined,
                ack: current?.state === "ringing" ? onAck : undefined,
                snooze: current?.state === "ringing" ? onSnooze : undefined,
                log: current ? onLog : undefined,
              }}
            />
          </div>
          <p className="sc-hero-status" role="status" data-testid="hero-pager-status">
            {current?.state === "ringing" ? `${current.code} ringing · ACK, SNOOZE, or LOG` : lastAction}
          </p>
        </div>
      </div>
    </section>
  );
}
