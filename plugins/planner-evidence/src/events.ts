import { createHash } from "node:crypto";
import type { ChatRecord } from "learnharness-plugin-api";
import { MAX_EVENT_ID_LENGTH, isRecord, type EvidenceEvent, type EvidenceKind } from "./contract.ts";

/** The host's question tools; a learner's answer is the call's saved tool result. */
const NATIVE_QUESTION_TOOLS = new Set(["quiz", "probe", "ask_user_question", "explain", "recall"]);
const NATIVE_ANSWER_KINDS = new Set(["quiz", "ask", "explain"]);
/** Answers to question types contributed by plugins use their own envelope. */
const PLUGIN_ANSWER_KIND = "plugin-question";
const CONCLUDE_TOOL = "conclude";
const DISMISSED_OUTCOME = "dismissed";
/** The custom markers the host itself treats as learner input (the learner's
 * thinking on a problem, a plugin problem submission, the "Next problem" go-ahead). */
const LEARNER_MARKERS = new Set(["practice-thinking", "plugin-problem-submission", "practice-next"]);

const PLAIN_ID_PART = /^[A-Za-z0-9_.-]+$/;
const MAX_TIME_MS = 8.64e15;

/** Stable event identity from the session, the message and the kind. The same
 * saved message always yields the same id, so a resend counts once. Ids that
 * would be too long or carry unusual characters fall back to a digest. */
export function eventId(kind: EvidenceKind, sessionId: string, messageId: string): string {
  const plain = `lh:${kind}:${sessionId}:${messageId}`;
  if (plain.length <= MAX_EVENT_ID_LENGTH && PLAIN_ID_PART.test(sessionId) && PLAIN_ID_PART.test(messageId)) return plain;
  const digest = createHash("sha256").update(JSON.stringify([sessionId, messageId])).digest("hex");
  return `lh:${kind}:${digest}`;
}

function instant(value: unknown): string | null {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_TIME_MS ? new Date(ms).toISOString() : null;
}

function isDismissed(outcome: unknown): boolean {
  // Models occasionally wrap bare enum words in quotes; the outcome is still dismissed.
  return typeof outcome === "string" && outcome.replace(/[^A-Za-z]/g, "") === DISMISSED_OUTCOME;
}

/** What one saved session proves the learner did: each given answer, each
 * concluded practice problem and each message the learner sent. Returns only
 * identity, kind and time; nothing the learner or the teacher wrote. */
export function deriveEvents(session: ChatRecord): EvidenceEvent[] {
  const events: EvidenceEvent[] = [];
  const seen = new Set<string>();
  const add = (kind: EvidenceKind, messageId: string, at: string | null) => {
    if (!at) return;
    const id = eventId(kind, session.id, messageId);
    if (seen.has(id)) return;
    seen.add(id);
    events.push({ id, kind, at });
  };

  // The outcome of a conclude call rides its arguments; the result only acknowledges it.
  const concludeOutcomes = new Map<string, unknown>();
  const messages: readonly unknown[] = Array.isArray(session.messages) ? session.messages : [];
  for (const message of messages) {
    if (!isRecord(message) || typeof message.id !== "string" || !message.id) continue;

    if (message.role === "user") {
      add("message", message.id, instant(message.timestamp));
      continue;
    }

    if (message.role === "custom") {
      if (typeof message.customType === "string" && LEARNER_MARKERS.has(message.customType)) {
        add("message", message.id, instant(message.timestamp));
      }
      continue;
    }

    if (message.role === "assistant") {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (!isRecord(block) || block.type !== "toolCall" || block.name !== CONCLUDE_TOOL || typeof block.id !== "string") continue;
        concludeOutcomes.set(block.id, isRecord(block.arguments) ? block.arguments.outcome : undefined);
      }
      continue;
    }

    // Refused and failed calls are saved as error results: they never happened.
    if (message.role !== "toolResult" || message.isError === true) continue;
    const details = isRecord(message.details) ? message.details : null;

    if (message.toolName === CONCLUDE_TOOL) {
      const callId = typeof message.toolCallId === "string" ? message.toolCallId : "";
      // A dismissed problem is saved as a synthesized conclude with this outcome.
      if (isDismissed(details?.outcome) || isDismissed(concludeOutcomes.get(callId))) continue;
      add("conclusion", message.id, instant(message.timestamp));
      continue;
    }

    if (!details || details.dismissed === true || typeof details.answeredAt !== "string") continue;
    const native = typeof message.toolName === "string" && NATIVE_QUESTION_TOOLS.has(message.toolName)
      && typeof details.kind === "string" && NATIVE_ANSWER_KINDS.has(details.kind);
    if (!native && details.kind !== PLUGIN_ANSWER_KIND) continue;
    add("answer", message.id, instant(details.answeredAt) ?? instant(message.timestamp));
  }
  return events;
}
