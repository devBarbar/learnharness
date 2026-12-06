export const FORMAT_VERSION = 1 as const;

/** The two configuration values, read from the server's environment. */
export const URL_VARIABLE = "PLANNER_EVIDENCE_URL";
export const TOKEN_VARIABLE = "PLANNER_EVIDENCE_TOKEN";

/** The planner's contract: POST {URL}/evidence/learning. */
export const EVIDENCE_PATH = "/evidence/learning";
export const MAX_EVENTS_PER_REQUEST = 500;
export const MAX_EVENT_ID_LENGTH = 128;

/** The planner counts an event only on the day it happened; older ones are not worth sending. */
export const MAX_EVENT_AGE_MS = 48 * 3_600_000;
export const REQUEST_TIMEOUT_MS = 15_000;
/** Minimum spacing between notebook activity events (at most one per minute). */
export const ACTIVITY_THROTTLE_MS = 60_000;

export const EVIDENCE_KINDS = ["answer", "conclusion", "message", "activity"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/** Everything that ever leaves this computer about one event: no text, no verdict. */
export interface EvidenceEvent {
  /** Stable across restarts, so sending an event twice counts once. */
  id: string;
  kind: EvidenceKind;
  /** ISO 8601 UTC instant ending in Z. */
  at: string;
}

export interface PlannerConfig {
  /** Base URL without a trailing slash. */
  url: string;
  token: string;
}

export interface StateFile {
  version: typeof FORMAT_VERSION;
  /** Derived but not yet accepted by the planner. */
  pending: EvidenceEvent[];
  /** Event id to event time, for events the planner accepted. */
  accepted: Record<string, string>;
  /** Event id to event time, for events the planner refused as unreadable (400). */
  rejected: Record<string, string>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === "string" && (EVIDENCE_KINDS as readonly string[]).includes(value);
}

/** Only an instant this plugin wrote itself: `new Date(ms).toISOString()`. */
export function isInstant(value: unknown): value is string {
  return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value));
}

export function isEvidenceEvent(value: unknown): value is EvidenceEvent {
  return isRecord(value)
    && typeof value.id === "string" && value.id.length >= 1 && value.id.length <= MAX_EVENT_ID_LENGTH
    && isEvidenceKind(value.kind)
    && isInstant(value.at);
}
