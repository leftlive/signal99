import { useState } from "react";
import PagerD1 from "./PagerD1";
import { asset } from "../lib/danMotion";
import { COMPARE_DATA } from "../lib/showcaseModel";

export default function ShowcaseCompare() {
  const [mobilePane, setMobilePane] = useState<"before" | "after">("before");

  return (
    <section className="sc-section sc-compare" id="compare" aria-labelledby="compare-title" data-testid="showcase-compare">
      <div className="sc-container">
        <header className="sc-section-head">
          <p className="sc-eyebrow">{COMPARE_DATA.eyebrow}</p>
          <h2 id="compare-title" className="sc-h2">{COMPARE_DATA.headline}</h2>
          <p className="sc-sub">{COMPARE_DATA.sub}</p>
        </header>

        <div className="sc-compare-tabs" role="tablist" aria-label="Before and after comparison">
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === "before"}
            className="sc-seg-btn"
            onClick={() => setMobilePane("before")}
            data-testid="compare-tab-before"
          >
            Without SIGNAL-99
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobilePane === "after"}
            className="sc-seg-btn"
            onClick={() => setMobilePane("after")}
            data-testid="compare-tab-after"
          >
            With SIGNAL-99
          </button>
        </div>

        <div className="sc-compare-grid" data-mobile-pane={mobilePane}>
          {/* Left: Without SIGNAL-99 */}
          <article className="sc-cmp-panel sc-cmp-panel--before" data-testid="compare-before">
            <div className="sc-cmp-head">
              <div className="sc-cmp-title-row">
                <span className="sc-dot sc-dot--amber" aria-hidden="true" />
                <h3>{COMPARE_DATA.before.title}</h3>
              </div>
              <p className="sc-cmp-stat sc-cmp-stat--warn tabular">{COMPARE_DATA.before.stat}</p>
            </div>

            <div className="sc-cmp-terms">
              {COMPARE_DATA.before.windows.map((win) => {
                const isStalled = "stalled" in win && win.stalled;
                return (
                  <div key={win.title} className={`sc-mini-term${isStalled ? " is-stalled" : ""}`}>
                    <div className="sc-mini-term-bar">
                      <span className="sc-mini-dots" aria-hidden="true"><i /><i /><i /></span>
                      <span className="sc-mini-term-title">{win.title}</span>
                      <span className={`sc-mini-badge${isStalled ? " is-stalled" : ""}`}>{win.status}</span>
                    </div>
                    <div className="sc-mini-term-body">
                      {win.lines.map((line) => (
                        <div key={line.text} className={`sc-mini-line tone-${line.tone}`}>
                          {line.text}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </article>

          {/* Right: With SIGNAL-99 */}
          <article className="sc-cmp-panel sc-cmp-panel--after" data-testid="compare-after">
            <div className="sc-cmp-head">
              <div className="sc-cmp-title-row">
                <span className="sc-dot sc-dot--lime" aria-hidden="true" />
                <h3>{COMPARE_DATA.after.title}</h3>
              </div>
              <p className="sc-cmp-stat sc-cmp-stat--ok tabular">{COMPARE_DATA.after.stat}</p>
            </div>

            <div className="sc-focus-desk">
              <div className="sc-focus-doc">
                <div className="sc-focus-doc-bar">
                  <span>FOCUS WORKSPACE · FULL-SCREEN</span>
                  <span className="sc-focus-pill">DO NOT DISTURB</span>
                </div>
                <h4>{COMPARE_DATA.after.focusTitle}</h4>
                <ul className="sc-focus-points">
                  {COMPARE_DATA.after.focusLines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>

              <div className="sc-focus-corner">
                <div className="sc-focus-pager-wrap">
                  <PagerD1
                    mode="amber"
                    ringing
                    link={{ label: "LINK", tone: "ok" }}
                    operator={{ label: "404", tone: "warn" }}
                    text={COMPARE_DATA.after.pagerText}
                    state="RINGING"
                    position="1/1"
                    pending="PENDING 1"
                    evidence={<span className="rx-btn ev off">CLAUDE-CODE</span>}
                  />
                </div>
                <div className="sc-focus-dan-badge">
                  <div className="sc-mini-dan-disc">
                    <img src={asset("idle.png")} alt="Dead-Line Dan on duty" width={56} height={56} draggable={false} />
                  </div>
                  <div className="sc-mini-dan-meta">
                    <strong>Dead-Line Dan</strong>
                    <span className="tabular">BIN 16 · 1 PAGED</span>
                  </div>
                </div>
              </div>

              <div className="sc-focus-rail" aria-label="Filtered traffic summary">
                {COMPARE_DATA.after.filteredItems.map((item) => {
                  const isPaged = "paged" in item && item.paged;
                  return (
                    <div key={item.text} className={`sc-rail-item${isPaged ? " is-paged" : ""}`}>
                      <span className="sc-rail-tag">{item.tag}</span>
                      <span className="sc-rail-text">{item.text}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
