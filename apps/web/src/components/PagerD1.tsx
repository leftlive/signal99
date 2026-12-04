import type { HTMLAttributes, ReactNode } from "react";

export const PAGER_WINDOW_SIZE = { width: 340, height: 230 };

type Key = "prev" | "ack" | "snooze" | "log" | "next";

const keys = [
  ["prev", "<", "previous page"],
  ["ack", "ACK", "ACK"],
  ["snooze", "SNOOZE", "SNOOZE"],
  ["log", "LOG", "LOG"],
  ["next", ">", "next page"],
] as const;

type Region = HTMLAttributes<HTMLDivElement> & {
  [key: `data-${string}`]: string | boolean | undefined;
};

type Props = {
  shell?: Region;
  lcd?: Region;
  mode?: "off" | "lit" | "amber";
  ringing?: boolean;
  link: { label: string; tone: "ok" | "bad" };
  operator: { label: string; tone: "ok" | "warn" | "dim" | "red" };
  text: ReactNode;
  state: ReactNode;
  position?: ReactNode;
  pending: ReactNode;
  evidence?: ReactNode;
  actions?: Partial<Record<Key, () => void>>;
  inactiveAck?: boolean;
};

export default function PagerD1({
  shell, lcd, mode = "off", ringing, link, operator, text, state, position, pending, evidence, actions, inactiveAck,
}: Props) {
  return (
    <div className="rx-fit">
      <div {...shell} className={`rx-d1 ${shell?.className ?? ""}`}>
        <span className={`rx-lamp ${link.tone}`} data-lamp="link" title={link.label} aria-hidden="true" />
        <span className={`rx-lamp ${operator.tone}`} data-lamp="op" title={operator.tone === "red" ? "911" : operator.label} aria-hidden="true" />
        <div {...lcd} className={`rx-lcd ${mode}${ringing ? " ringing" : ""} ${lcd?.className ?? ""}`}>
          <div className="rx-top">
            <span data-testid="link">{link.label}</span>
            <span data-testid="op">{operator.label}</span>
          </div>
          <div className="rx-lcd-text">{text}</div>
          <div className="rx-lcd-foot">
            <span>{state}</span>
            <span>{position}</span>
          </div>
          <div className="rx-lcd-actions">
            <span className="rx-pending" data-testid="pending">{pending}</span>
            {evidence}
          </div>
        </div>
        {keys.map(([key, name, label]) => (
          <button key={key} type="button" className={`rx-btn ${key === "prev" || key === "next" ? "sm" : "key"}`}
            data-key={key} data-testid={key} aria-label={label}
            onClick={key === "ack" && inactiveAck ? undefined : actions?.[key]}
            aria-disabled={key === "ack" && inactiveAck || undefined} disabled={!actions?.[key]}>
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
