import { useEffect, useId, useRef, useState } from "react";
import { asset } from "../lib/danMotion";
import { evidenceOf, pendingPages, type PagerPage } from "../lib/pagerModel";
import type { Signal } from "../lib/useTransmitter";

export type BoardEntry = {
  id: string;
  label: string;
  mark?: string;
  detail: string;
  status: string;
  href?: string;
  canOpen?: boolean;
};

export function pageBoardEntries(pages: PagerPage[], signals: Signal[], channel: string, origin: string): BoardEntry[] {
  return pendingPages(pages).filter((page) => page.state === "acked").slice(0, 5).map((page) => {
    const signal = signals.find((item) => item.id === page.signalId);
    return {
      id: page.signalId,
      label: page.code,
      detail: signal?.content ?? page.text,
      status: "Acknowledged · pending review",
      href: evidenceOf(page, channel, origin) ?? undefined,
      canOpen: !!signal,
    };
  });
}

export default function Chalkboard({ entries, inline = false, onOpen }: {
  entries: BoardEntry[];
  inline?: boolean;
  onOpen?: (id: string) => void;
}) {
  const id = useId();
  const shell = useRef<HTMLDivElement>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeButton = useRef<HTMLButtonElement>(null);
  const suppressFocus = useRef(false);
  const [selection, setSelection] = useState<{ id: string; expanded: boolean }>();
  const active = entries.find((entry) => entry.id === selection?.id);

  function cancelClose() {
    clearTimeout(timer.current);
  }

  function reveal(entry: BoardEntry) {
    cancelClose();
    setSelection((previous) => previous?.expanded ? previous : { id: entry.id, expanded: false });
  }

  function recede() {
    cancelClose();
    timer.current = setTimeout(() => {
      if (!shell.current?.contains(document.activeElement)) {
        setSelection((previous) => previous?.expanded ? previous : undefined);
      }
    }, 260);
  }

  function focusPin(entryId: string) {
    suppressFocus.current = true;
    triggers.current.get(entryId)?.focus({ preventScroll: true });
    suppressFocus.current = false;
  }

  useEffect(() => cancelClose, []);
  useEffect(() => {
    if (selection?.expanded) closeButton.current?.focus({ preventScroll: true });
  }, [selection?.id, selection?.expanded]);
  useEffect(() => {
    if (!active) return;
    const outside = (event: PointerEvent) => {
      if (!shell.current?.contains(event.target as Node)) setSelection(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      cancelClose();
      if (shell.current?.contains(document.activeElement)) {
        focusPin(active.id);
        event.stopPropagation();
        event.preventDefault();
      }
      setSelection(undefined);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [active?.id]);

  if (inline && !entries.length) return null;
  return (
    <div ref={shell} className={inline ? "board-shell board-inline" : "board-shell"} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) {
        setSelection((previous) => previous?.expanded ? previous : undefined);
      }
    }}>
      <div className="chalkboard-layer">
        {!inline && <img className="chalkboard-img" src={asset("blank-chalkboard.png")} alt="" draggable={false} />}
        {!!entries.length && (
          <div className="board-items" aria-label="Pinned notes" data-testid={inline ? "mobile-board-items" : "board-items"}>
            {inline && <span className="board-inline-label">Pinned notes</span>}
            {entries.map((entry) => (
              <button type="button" key={entry.id} className="board-pin" ref={(node) => {
                if (node) triggers.current.set(entry.id, node);
                else triggers.current.delete(entry.id);
              }}
                aria-label={`Pinned note ${entry.label}`}
                aria-expanded={active?.id === entry.id}
                aria-controls={active?.id === entry.id ? id : undefined}
                onPointerEnter={(event) => { if (event.pointerType !== "touch") reveal(entry); }}
                onPointerLeave={recede}
                onFocus={() => { if (!suppressFocus.current) reveal(entry); }}
                onClick={() => {
                  cancelClose();
                  setSelection((previous) => previous?.id === entry.id && previous.expanded ? undefined : { id: entry.id, expanded: true });
                }}>
                {inline ? entry.label : entry.mark ?? entry.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {active && (
        <section id={id} className="board-detail" aria-label={`Details for ${active.label}`} data-testid="board-detail"
          onPointerEnter={cancelClose} onPointerLeave={recede}>
          <header>
            <strong>{active.label}</strong>
            <button type="button" className="board-close" ref={closeButton} aria-label="Close pinned note" onClick={() => {
              focusPin(active.id);
              setSelection(undefined);
            }}>×</button>
          </header>
          <p className="board-status">{active.status}</p>
          <div className="board-content" tabIndex={0}>
            <p className="board-text">{active.detail}</p>
            {active.href && <a href={active.href} target="_blank" rel="noopener noreferrer">Open evidence</a>}
            {onOpen && active.canOpen && <button type="button" onClick={() => {
              focusPin(active.id);
              setSelection(undefined);
              onOpen(active.id);
            }}>Open decision</button>}
          </div>
        </section>
      )}
    </div>
  );
}
