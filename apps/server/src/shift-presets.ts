// Stored directives are also the preset identifiers. Match whole strings so
// editing a preset creates a custom directive.
export const DEFAULT_DIRECTIVE =
  "Page only: production outages, payment failures, security incidents, " +
  "or blocked tasks waiting on a human decision. Drop everything else: " +
  "chit-chat, marketing, routine notifications, and status updates.";

const legacyStandard = [
  "Page production outages (911) and blockers that need a human decision (404). Hold routine completions.",
  "Page deployment milestones (200), migration gates (404), and production regressions (911). Hold non-release reviews and drop general chat.",
  "Page production outages (911), blockers that need a human decision (404), and high-priority human escalations (001). Hold routine completions.",
];
const legacyAfterHours = "Page only fatal production outages (911). Hold engineering tasks until 09:00 shift start and drop routine noise.";
const legacyDeep = "Page on production outages (911), blocked Kiro gates (404), and verified builds (200). Auto-retry flaky CI once when authorized. Hold status checks and PR nits.";
const legacyOnCall = "Page only production outages (911) and direct human escalations (001). Hold completions and routine checks until shift handoff.";

export const shiftPresets = [
  { label: "Deep work", detent: "DEEP", directive: "Page urgent production incidents (911), including outages, payment failures, and active security incidents, and blockers that need a human decision (404). Drop routine updates and completions." },
  { label: "Release", detent: "RELEASE", directive: "Page urgent production incidents (911), blockers and migration gates that need a human decision (404), and verified deployment milestones (200). Drop routine updates and general chat." },
  { label: "On-call", detent: "ON-CALL", directive: "Page urgent production incidents (911), blockers that need a human decision (404), and direct high-priority human escalations (001). Drop routine updates and completions." },
  { label: "After hours", directive: "Page only fatal production outages (911). Drop other inbound events during this shift." },
];

export function shiftPresetIndex(directive?: string): number {
  if (directive === legacyAfterHours) return 3;
  if (directive === DEFAULT_DIRECTIVE || directive === legacyDeep) return 0;
  if (directive === legacyOnCall) return 2;
  const previous = directive === undefined ? -1 : legacyStandard.indexOf(directive);
  if (previous >= 0) return previous;
  return shiftPresets.findIndex((preset) => preset.directive === directive);
}
