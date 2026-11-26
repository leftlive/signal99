import { useEffect, useState } from "react";

interface DirectiveEditorProps {
  /** Current directive from server (fed from SSE init) */
  directive: string;
  /** Callback when SAVE is clicked; receives the edited text */
  onSave: (newDirective: string) => Promise<void>;
}

/**
 * Shift directive editor: textarea + SAVE button + inline saved/failed state.
 * Pure view of props + local textarea state; parent owns the canonical directive.
 */
export function DirectiveEditor({ directive, onSave }: DirectiveEditorProps) {
  const [text, setText] = useState(directive);
  const [saveState, setSaveState] = useState<string>("");
  const [isSaving, setIsSaving] = useState(false);

  // Sync textarea to prop when directive changes from SSE
  // Only clear saveState if this is a genuine external change (directive differs from text).
  // If directive === text, it's the echo of our own save; keep "saved ✓" visible.
  useEffect(() => {
    if (directive !== text) {
      // Genuine external change: sync textarea and clear saved/failed state
      setText(directive);
      setSaveState("");
    }
    // Else: directive equals text (echo of our save), so leave both unchanged
  }, [directive]);

  async function handleSave() {
    setIsSaving(true);
    setSaveState("");
    try {
      await onSave(text);
      setSaveState("saved ✓");
      // Clear the saved state after 3s
      setTimeout(() => setSaveState(""), 3000);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveState(`save failed: ${message}`);
      // Keep the failed state visible; user can retry
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="mb-6">
      <h3 className="mb-2 text-xs font-bold tracking-widest text-[#6B7280]">
        SHIFT DIRECTIVE
      </h3>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Page only: prod outages, security incidents, urgent customer changes. Drop marketing mail, chit-chat, routine PRs."
        className="mb-2 h-20 w-full resize-none rounded-none border border-[#22252A] bg-[#14161A] p-3 font-mono text-sm text-[#E6E8EC] outline-none focus:border-[#6B7280]"
      />
      <div className="flex items-center gap-2">
        <button
          onClick={handleSave}
          disabled={isSaving}
          className="border border-[#22252A] bg-[#14161A] px-4 py-2 text-sm font-bold tracking-wide hover:bg-[#1c1f24] disabled:opacity-50"
        >
          {isSaving ? "SAVING…" : "SAVE"}
        </button>
        {saveState && (
          <span className="font-mono text-xs text-[#6B7280]">{saveState}</span>
        )}
      </div>
    </div>
  );
}
