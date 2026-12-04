import DanSprite from "./DanSprite";
import { asset, type DanStage } from "../lib/danMotion";

interface Props {
  dan: DanStage;
  alert?: string;
  size?: "md" | "sm";
  notes?: readonly { text: string; tone?: "amber" | "lime" | "red" }[];
}

const DEFAULT_NOTES = [
  { text: "404", tone: "amber" as const },
  { text: "#17", tone: "lime" as const },
] as const;

export default function ShowcaseDanPet({ dan, alert = "idle", size = "md", notes = DEFAULT_NOTES }: Props) {
  return (
    <div className={`sc-dan-pet-ring${size === "sm" ? " sc-dan-pet-ring--sm" : ""}`} data-alert={alert}>
      <div className="sc-dan-pet-stage" data-dan-action={dan.frame.action}>
        <DanSprite frame={dan.frame} />
        <img className="sc-dan-board-img" src={asset("blank-chalkboard.png")} alt="" draggable={false} aria-hidden="true" />
        <span className="sc-dan-board-notes" aria-hidden="true">
          {notes.slice(0, 2).map((note) => (
            <i key={note.text} className={`sc-dan-note tone-${note.tone ?? "amber"}`}>
              {note.text}
            </i>
          ))}
        </span>
      </div>
    </div>
  );
}
