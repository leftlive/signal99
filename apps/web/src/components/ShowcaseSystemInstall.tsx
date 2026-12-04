import { useEffect, useRef, useState } from "react";
import { INSTALL_PROMPT, INSTALL_STEPS_CREW, PRIVACY_STATEMENT, PROTOCOL_SPECS, CREW_RELEASES_URL } from "../lib/showcaseModel";

type CopyId = "kiro" | "claude-codex";

function CopyPromptButton({ id, client }: { id: CopyId; client: string }) {
  const [status, setStatus] = useState<"Copied" | "Copy failed">();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const attempt = useRef(0);

  useEffect(() => () => {
    attempt.current++;
    clearTimeout(timer.current);
  }, []);

  async function copyPrompt() {
    const current = ++attempt.current;
    let result: NonNullable<typeof status>;
    try {
      await navigator.clipboard.writeText(INSTALL_PROMPT);
      result = "Copied";
    } catch {
      result = "Copy failed";
    }
    if (current !== attempt.current) return;
    clearTimeout(timer.current);
    setStatus(result);
    timer.current = setTimeout(() => setStatus(undefined), 2000);
  }

  return (
    <>
      <button className="sc-btn sc-btn--ghost sc-copy-btn" type="button" aria-label={`Copy setup prompt for ${client}`} onClick={() => void copyPrompt()} data-testid={`install-${id}`}>
        <span className={status ? "sc-copy-label-hidden" : undefined}>Copy setup prompt</span>
        {status && <span>{status}</span>}
      </button>
      <span className="sc-copy-status" role="status" data-testid={`install-${id}-status`}>
        {status === "Copy failed" ? "Copy failed. Select the prompt in the Kiro CLI card to copy it manually." : status}
      </span>
    </>
  );
}

export default function ShowcaseSystemInstall() {
  return (
    <section className="sc-section sc-system" id="install" aria-labelledby="system-title" data-testid="showcase-system">
      <div className="sc-container">
        <h2 id="system-title" className="sc-h2">Install SIGNAL-99</h2>
        <dl className="sc-code-legend">
          {PROTOCOL_SPECS.map(({ code, name, tone }) => (
            <div key={code} data-tone={tone}>
              <dt>{code}</dt><dd>{name}</dd>
            </div>
          ))}
        </dl>
        <div className="sc-install-stack">
          <article className="sc-install-row sc-install-row--primary" data-testid="install-row-crew" data-order="1">
            <header className="sc-install-head">
              <h3>Kiro Crew</h3>
              <span className="sc-install-tag">Recommended</span>
            </header>
            <ol className="sc-crew-steps" data-testid="install-crew">
              {INSTALL_STEPS_CREW.map((step) => (
                <li key={step.num} className="sc-crew-step">
                  <span className="sc-crew-num" aria-hidden="true">{step.num}</span>
                  <div className="sc-crew-body">
                    <h4>{step.title}</h4>
                    {step.download && <a className="sc-crew-download" href={CREW_RELEASES_URL} target="_blank" rel="noopener noreferrer">{step.download}</a>}
                    {step.command && <pre className="sc-install-code" tabIndex={0} aria-label={step.title}><code>{step.command}</code></pre>}
                    <p>{step.note}</p>
                  </div>
                </li>
              ))}
            </ol>
          </article>
          <article className="sc-install-row" data-testid="install-row-kiro" data-order="2">
            <header className="sc-install-head">
              <h3>Kiro CLI</h3>
              <CopyPromptButton id="kiro" client="Kiro CLI" />
            </header>
            <p className="sc-install-lead">Paste this into a Kiro CLI session in your project. Needs Node.js 22.12+ or 24.</p>
            <pre className="sc-install-prompt" data-testid="install-prompt" tabIndex={0} aria-label="Setup prompt for Kiro CLI">{INSTALL_PROMPT}</pre>
          </article>
          <article className="sc-install-row sc-install-row--compact" data-testid="install-row-claude-codex" data-order="3">
            <header className="sc-install-head">
              <h3>Claude Code &amp; Codex</h3>
              <CopyPromptButton id="claude-codex" client="Claude Code and Codex" />
            </header>
          </article>
        </div>
        <p className="sc-privacy">{PRIVACY_STATEMENT}</p>
      </div>
    </section>
  );
}
