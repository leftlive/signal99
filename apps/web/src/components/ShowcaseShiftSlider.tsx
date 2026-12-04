import { useRef } from "react";
import { SHIFT_STRATEGIES } from "../lib/showcaseModel";

/**
 * The detent slider from the TX-01 deck (same markup and classes as the console),
 * with the three positions the Strategy Lab uses. `value` -1 hides the knob.
 */
export default function ShowcaseShiftSlider({
  value,
  onChange,
  busy = false,
  describedBy,
}: {
  value: number;
  onChange: (index: number) => void;
  busy?: boolean;
  describedBy?: string;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      className="shift-selector"
      role="radiogroup"
      aria-label="Shift preset"
      aria-describedby={describedBy}
      aria-disabled={busy || undefined}
      data-position={value}
      data-testid="shift-slider"
    >
      <div className="shift-groove" aria-hidden="true"><span className="shift-knob" /></div>
      {SHIFT_STRATEGIES.map((item, index) => (
        <button
          key={item.detent}
          ref={(button) => { buttons.current[index] = button; }}
          type="button"
          role="radio"
          className="shift-detent"
          aria-checked={value === index}
          tabIndex={index === Math.max(0, value) ? 0 : -1}
          data-testid={`shift-detent-${item.detent.toLowerCase()}`}
          onClick={() => onChange(index)}
          onKeyDown={(event) => {
            const offset = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[event.key];
            if (offset === undefined) return;
            event.preventDefault();
            const next = (index + offset + SHIFT_STRATEGIES.length) % SHIFT_STRATEGIES.length;
            buttons.current[next]?.focus();
            onChange(next);
          }}
        >
          {item.detent}
        </button>
      ))}
    </div>
  );
}
