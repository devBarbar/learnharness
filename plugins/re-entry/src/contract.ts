export const FORMAT_VERSION = 1 as const;

export const ALLOWED_GAP_HOURS = [12, 24, 48, 72] as const;
export type GapHours = (typeof ALLOWED_GAP_HOURS)[number];
export const DEFAULT_GAP_HOURS: GapHours = 24;

export const RECALL_OUTCOMES = ["held", "partial", "missed", "skipped"] as const;
export type RecallOutcome = (typeof RECALL_OUTCOMES)[number];

export type ReentryTrigger = "resume" | "new-session";
export type ReentryAgent = "teacher" | "prober";

export const MAX_RESUME_ITEMS = 2;
export const MAX_PRIOR_ITEMS = 12;
export const MAX_PROBER_RECORDS_PER_SESSION = 2;
export const FRAGILE_CONFIDENCE_THRESHOLD = 60;

export const TEACHER_INSTRUCTIONS = `If a tool named \`reentry_brief\` is among your tools, the learner has just come back to this lesson after a break. Call it before anything else. Then remind the learner in one sentence where the lesson stood.

For each item it returns, at most two and one at a time: state the item's conclusion and ask the learner to rebuild from memory why it is true. Use \`ask_user_question\` with no options, so the answer can be written in words or by hand. Do not show the premises, hint, or re-teach before the answer.

The learner may skip. If so, call \`reentry_record\` with \`skipped\` and move on.

After an answer, compare it with the item's reference premises and call \`reentry_record\` with \`held\`, \`partial\` or \`missed\`. Say plainly whether the reasoning held and where it broke. Repair any missed step before building on it, and show the reference only when something was missed. Then continue the lesson where it stood.`;

export const PROBER_INSTRUCTIONS = `If a tool named \`reentry_prior\` is among your tools, call it after reading the map. It lists reasoning the learner was taught in earlier sessions and what was last shown on each.

Only where the new goal depends on one of these, ask the learner to rebuild it cold before treating it as held: state the conclusion and ask why it is true, with \`ask_user_question\` and no options. At most two. Record each with \`reentry_record\`. Never review earlier material the goal does not depend on.`;

export interface FrozenConclusion {
  name: string;
  statement: string;
}

export interface FrozenReference {
  conclusion: FrozenConclusion;
  premises: string[];
}

export interface RecordedAnswer {
  text: string;
  viaIpad: boolean;
  notebookAttached: boolean;
}

export interface RecallRecord {
  version: typeof FORMAT_VERSION;
  timestamp: string;
  chatId: string;
  agent: ReentryAgent;
  trigger: ReentryTrigger;
  gapHours: number | null;
  itemId: string;
  chainId: string;
  reference: FrozenReference;
  questionToolCallId: string | null;
  answer: RecordedAnswer | null;
  outcome: RecallOutcome;
  note: string | null;
}

export interface PendingGap {
  triggerMessageId: string;
  previousMessageId: string;
  previousTimestamp: number;
  triggerTimestamp: number;
  gapHours: number;
  detectedAt: string;
}

export interface OpenItem {
  itemId: string;
  chainId: string;
  agent: ReentryAgent;
  trigger: ReentryTrigger;
  gapHours: number | null;
  reference?: FrozenReference;
  sourceToolCallId: string;
  offeredAtMessageCount: number;
  createdAt: string;
}

export interface SessionReentryState {
  pendingGap: PendingGap | null;
  handledGapMessageIds: string[];
  priorCalled: boolean;
  openItems: OpenItem[];
}

export interface StateFile {
  version: typeof FORMAT_VERSION;
  sessions: Record<string, SessionReentryState>;
}

export interface SettingsFile {
  version: typeof FORMAT_VERSION;
  gapHours: GapHours;
  revision: number;
}

export interface SettingsView {
  gapHours: GapHours;
  revision: number;
}

export interface ReentryRecordDetails {
  itemId: string;
  chainId: string;
  outcome: RecallOutcome;
  conclusionName: string;
  note: string | null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isGapHours(value: unknown): value is GapHours {
  return typeof value === "number" && (ALLOWED_GAP_HOURS as readonly number[]).includes(value);
}

export function isRecallOutcome(value: unknown): value is RecallOutcome {
  return typeof value === "string" && (RECALL_OUTCOMES as readonly string[]).includes(value);
}

export function isFrozenReference(value: unknown): value is FrozenReference {
  if (!isRecord(value)) return false;
  if (!isRecord(value.conclusion)) return false;
  if (typeof value.conclusion.name !== "string" || !value.conclusion.name.trim()) return false;
  if (typeof value.conclusion.statement !== "string" || !value.conclusion.statement.trim()) return false;
  if (!Array.isArray(value.premises) || value.premises.length === 0) return false;
  return value.premises.every(premise => typeof premise === "string" && premise.trim().length > 0);
}

export function parseGapHoursInput(input: unknown): GapHours {
  if (!isRecord(input) || !("gapHours" in input)) {
    throw new Error("Expected { gapHours } with one of 12, 24, 48, or 72.");
  }
  const value = input.gapHours;
  if (!isGapHours(value)) {
    throw new Error(`Gap length must be one of ${ALLOWED_GAP_HOURS.join(", ")} hours.`);
  }
  return value;
}

export function parseSettingsView(value: unknown): SettingsView {
  if (!isRecord(value) || !isGapHours(value.gapHours) || typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new Error("Invalid Re-entry settings payload.");
  }
  return { gapHours: value.gapHours, revision: value.revision };
}

export function parseReentryRecordDetails(value: unknown): ReentryRecordDetails | null {
  if (!isRecord(value)) return null;
  if (!isRecallOutcome(value.outcome)) return null;
  if (typeof value.conclusionName !== "string" || !value.conclusionName.trim()) return null;
  const itemId = typeof value.itemId === "string" ? value.itemId : "";
  const chainId = typeof value.chainId === "string" ? value.chainId : "";
  const note = typeof value.note === "string" && value.note.trim() ? value.note.trim() : null;
  return { itemId, chainId, outcome: value.outcome, conclusionName: value.conclusionName, note };
}
