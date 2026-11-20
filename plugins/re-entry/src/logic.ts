import type { ChatRecord, GraphChain, GraphNode, GraphSnapshot } from "learnharness-plugin-api";
import {
  FRAGILE_CONFIDENCE_THRESHOLD,
  MAX_PRIOR_ITEMS,
  MAX_RESUME_ITEMS,
  isRecord,
  type FrozenReference,
  type PendingGap,
  type RecallOutcome,
  type RecallRecord,
  type RecordedAnswer,
  type SessionReentryState,
} from "./contract.ts";

type SessionMessage = ChatRecord["messages"][number];

const NATIVE_QUESTION_TOOLS = new Set(["quiz", "probe", "ask_user_question", "explain", "recall"]);
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

export interface CurrentPlanNode {
  id: string;
  title: string;
  summary?: string;
}

export interface GapDetectionResult {
  pendingGap: PendingGap | null;
  newlyDetected: boolean;
}

export interface RankedChainCandidate {
  chain: GraphChain;
  reference: FrozenReference;
  tier: 1 | 2 | 3 | 4 | 5;
  fragile: boolean;
  ageMs: number;
  lastRecord: RecallRecord | null;
  lastRecordedMs: number;
  sourceChatId: string;
  sourceSessionTitle: string;
}

export type AnswerLookupResult =
  | { ok: true; questionToolCallId: string; answer: RecordedAnswer }
  | { ok: false; dismissed?: true; error: string };

/** True when a persisted transcript message represents learner input: either a
 * user message or an answered (non-error, non-dismissed) question tool result. */
export function isLearnerInputMessage(message: SessionMessage): boolean {
  if (message.role === "user") return true;
  if (message.role !== "toolResult" || message.isError) return false;
  if (!isRecord(message.details)) return false;
  if (NATIVE_QUESTION_TOOLS.has(message.toolName)) {
    return message.details.dismissed !== true;
  }
  return message.details.kind === "plugin-question";
}

/** Detect an unhandled gap between the learner's newest input and the message
 * immediately before it. Preserves any existing unhandled pendingGap across turns. */
export function detectGap(
  messages: readonly SessionMessage[],
  thresholdHours: number,
  sessionState: Pick<SessionReentryState, "pendingGap" | "handledGapMessageIds">,
): GapDetectionResult {
  if (sessionState.pendingGap) {
    return { pendingGap: sessionState.pendingGap, newlyDetected: false };
  }

  let newestInputIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && isLearnerInputMessage(message)) {
      newestInputIndex = i;
      break;
    }
  }
  if (newestInputIndex <= 0) {
    return { pendingGap: null, newlyDetected: false };
  }

  // Only treat the newest learner input as an active arrival if the assistant
  // has not already responded after it.
  for (let i = newestInputIndex + 1; i < messages.length; i++) {
    if (messages[i]?.role === "assistant") {
      return { pendingGap: null, newlyDetected: false };
    }
  }

  const newest = messages[newestInputIndex]!;
  if (sessionState.handledGapMessageIds.includes(newest.id)) {
    return { pendingGap: null, newlyDetected: false };
  }
  if (typeof newest.timestamp !== "number" || !Number.isFinite(newest.timestamp)) {
    return { pendingGap: null, newlyDetected: false };
  }

  // The learner's return can write more than one entry at once: typing a
  // message while a question is still open first saves a dismissal stamped
  // "now", then the message. Comparing only the newest input with the entry
  // right before it would hide the break. So look for the widest hole between
  // consecutive entries from the last assistant message up to the newest input.
  let spanStart = newestInputIndex;
  while (spanStart > 0 && messages[spanStart - 1]?.role !== "assistant") spanStart--;
  if (spanStart === 0) spanStart = 1;

  let widestMs = -1;
  let before: SessionMessage | undefined;
  for (let i = spanStart; i <= newestInputIndex; i++) {
    const earlier = messages[i - 1];
    const later = messages[i];
    if (!earlier || !later) continue;
    if (typeof earlier.timestamp !== "number" || !Number.isFinite(earlier.timestamp)) continue;
    if (typeof later.timestamp !== "number" || !Number.isFinite(later.timestamp)) continue;
    const holeMs = later.timestamp - earlier.timestamp;
    if (holeMs > widestMs) {
      widestMs = holeMs;
      before = earlier;
    }
  }
  if (!before) {
    return { pendingGap: null, newlyDetected: false };
  }

  const gapHours = widestMs / MS_PER_HOUR;
  if (gapHours < thresholdHours) {
    return { pendingGap: null, newlyDetected: false };
  }

  return {
    newlyDetected: true,
    pendingGap: {
      triggerMessageId: newest.id,
      previousMessageId: before.id,
      previousTimestamp: before.timestamp,
      triggerTimestamp: newest.timestamp,
      gapHours,
      detectedAt: new Date(newest.timestamp).toISOString(),
    },
  };
}

/** Derive the current plan node from the session's plan tree and transcript,
 * matching core/contracts/plan.ts derivePlanStatusesLh using public types only. */
export function currentPlanNodeOf(session: ChatRecord): CurrentPlanNode | null {
  const tree = session.tree;
  if (!tree || !Array.isArray(tree.nodes) || tree.nodes.length === 0) return null;
  const nodesById = new Map(tree.nodes.map(node => [node.id, node]));
  const runs: string[] = [];

  for (const message of session.messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    const lhQuestions = isRecord(message.lhQuestions) ? message.lhQuestions : undefined;
    for (let contentIndex = 0; contentIndex < message.content.length; contentIndex++) {
      const block = message.content[contentIndex];
      if (!block || block.type !== "toolCall") continue;
      const annotation = lhQuestions ? lhQuestions[String(contentIndex)] : undefined;
      let nodeId: unknown;
      if (annotation !== undefined) {
        if (isRecord(annotation) && typeof annotation.questionId === "string" && annotation.variant === "teach" && isRecord(annotation.input)) {
          nodeId = annotation.input.nodeId;
        } else {
          continue;
        }
      } else if (block.name === "quiz" || block.name === "explain") {
        nodeId = isRecord(block.arguments) ? block.arguments.nodeId : undefined;
      } else {
        continue;
      }
      if (typeof nodeId !== "string" || !nodesById.has(nodeId)) continue;
      if (runs.at(-1) !== nodeId) runs.push(nodeId);
    }
  }

  const currentId = runs.at(-1);
  if (!currentId) return null;
  const node = nodesById.get(currentId);
  if (!node) return null;
  return {
    id: node.id,
    title: node.title,
    ...(typeof node.summary === "string" && node.summary.trim() ? { summary: node.summary } : {}),
  };
}

export function buildFrozenReference(chain: GraphChain, nodesById: ReadonlyMap<string, GraphNode>): FrozenReference | null {
  const conclusion = nodesById.get(chain.conclusion);
  if (!conclusion || !conclusion.name.trim() || !conclusion.statement.trim()) return null;
  if (!Array.isArray(chain.premises) || chain.premises.length === 0) return null;
  const premises: string[] = [];
  for (const premiseId of chain.premises) {
    const node = nodesById.get(premiseId);
    if (!node || !node.statement.trim()) return null;
    premises.push(node.statement);
  }
  return {
    conclusion: { name: conclusion.name, statement: conclusion.statement },
    premises,
  };
}

function buildMessageIndex(messages: readonly SessionMessage[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message && typeof message.id === "string" && !index.has(message.id)) {
      index.set(message.id, i);
    }
  }
  return index;
}

interface SessionAnchors {
  eligible: boolean;
  indices: number[];
  timestamps: number[];
}

function resolveSessionAnchors(
  chain: GraphChain,
  session: ChatRecord,
  nodesById: ReadonlyMap<string, GraphNode>,
  gapBoundary?: { triggerIndex: number; triggerTimestamp: number },
): SessionAnchors {
  const points = chain.provenance.filter(pt => pt.chatId === session.id);
  if (points.length === 0) {
    return { eligible: false, indices: [], timestamps: [] };
  }

  const messageIndex = buildMessageIndex(session.messages);
  const withinGap = (idx: number): boolean => (gapBoundary ? idx < gapBoundary.triggerIndex : true);

  const directMessagePoints = points.filter(pt => pt.messageId.trim().length > 0);
  if (directMessagePoints.length > 0) {
    const indices: number[] = [];
    const timestamps: number[] = [];
    for (const pt of directMessagePoints) {
      const idx = messageIndex.get(pt.messageId);
      if (idx === undefined || !withinGap(idx)) continue;
      indices.push(idx);
      const ts = session.messages[idx]?.timestamp;
      if (typeof ts === "number" && Number.isFinite(ts)) timestamps.push(ts);
    }
    return { eligible: indices.length > 0, indices, timestamps };
  }

  // Host graph merger (src/core/graph.ts) records chat-level provenance
  // (messageId: "") on chains while stamping passage messageIds on nodes.
  // When a chain only has chat-level provenance for this session, fall back
  // to its conclusion node's (then premise nodes') message anchors in this
  // session, and finally to chain.createdAt.
  const memberIds = [chain.conclusion, ...chain.premises];
  const conclusionNode = nodesById.get(chain.conclusion);
  const collectNodeAnchors = (node: GraphNode | undefined): number[] => {
    if (!node) return [];
    const out: number[] = [];
    for (const pt of node.provenance) {
      if (pt.chatId !== session.id || !pt.messageId.trim()) continue;
      const idx = messageIndex.get(pt.messageId);
      if (idx !== undefined) out.push(idx);
    }
    return out;
  };

  const conclusionIndices = collectNodeAnchors(conclusionNode);
  const allMemberIndices = memberIds.flatMap(id => collectNodeAnchors(nodesById.get(id)));

  if (conclusionIndices.length > 0 || allMemberIndices.length > 0) {
    const gateIndices = conclusionIndices.length > 0 ? conclusionIndices : allMemberIndices;
    const validGate = gateIndices.filter(withinGap);
    if (validGate.length === 0) {
      return { eligible: false, indices: [], timestamps: [] };
    }
    const validAnchors = [...new Set(allMemberIndices.filter(withinGap))].sort((a, b) => a - b);
    const timestamps: number[] = [];
    for (const idx of validAnchors) {
      const ts = session.messages[idx]?.timestamp;
      if (typeof ts === "number" && Number.isFinite(ts)) timestamps.push(ts);
    }
    return { eligible: true, indices: validAnchors, timestamps };
  }

  // No message anchors on chain or member nodes: fall back to createdAt.
  const createdMs = Date.parse(chain.createdAt);
  if (gapBoundary) {
    const eligible = Number.isFinite(createdMs) && createdMs < gapBoundary.triggerTimestamp;
    return { eligible, indices: [], timestamps: [] };
  }
  return { eligible: true, indices: [], timestamps: [] };
}

/** Fragile iff for at least one provenance message anchor in the session,
 * the first answered `quiz` or `probe` check at or after that message was
 * wrong, was "don't know", or had confidence below 60 (0-100 scale). */
export function isFragileInSession(
  messages: readonly SessionMessage[],
  anchorIndices: readonly number[],
  maxExclusiveIndex?: number,
): boolean {
  const limit = maxExclusiveIndex !== undefined ? Math.min(maxExclusiveIndex, messages.length) : messages.length;
  for (const startIndex of anchorIndices) {
    for (let i = Math.max(0, startIndex); i < limit; i++) {
      const message = messages[i];
      if (!message || message.role !== "toolResult" || message.isError) continue;
      if (message.toolName !== "quiz" && message.toolName !== "probe") continue;
      if (!isRecord(message.details)) continue;
      if (message.details.dismissed === true) continue;
      if (message.toolName === "quiz" && message.details.questionType === "predict") continue;

      const wrong = message.details.correct === false;
      const dontKnow = message.details.dontKnow === true;
      const confidence = message.details.confidence;
      const lowConfidence = typeof confidence === "number" && Number.isFinite(confidence) && confidence < FRAGILE_CONFIDENCE_THRESHOLD;
      if (wrong || dontKnow || lowConfidence) return true;
      break;
    }
  }
  return false;
}

function lastRecallByChain(recallHistory: readonly RecallRecord[]): Map<string, RecallRecord> {
  const latest = new Map<string, RecallRecord>();
  for (const record of recallHistory) {
    const prev = latest.get(record.chainId);
    if (!prev) {
      latest.set(record.chainId, record);
      continue;
    }
    const prevMs = Date.parse(prev.timestamp);
    const nextMs = Date.parse(record.timestamp);
    if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs) || nextMs >= prevMs) {
      latest.set(record.chainId, record);
    }
  }
  return latest;
}

function tierOf(lastRecord: RecallRecord | null, fragile: boolean): 1 | 2 | 3 | 4 | 5 {
  if (lastRecord) {
    if (lastRecord.outcome === "skipped") return 1;
    if (lastRecord.outcome === "missed" || lastRecord.outcome === "partial") return 2;
    return 5;
  }
  return fragile ? 3 : 4;
}

function compareCandidates(a: RankedChainCandidate, b: RankedChainCandidate): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.tier === 1) {
    // Most recently skipped first (last re-entry), then oldest chain.
    if (b.lastRecordedMs !== a.lastRecordedMs) return b.lastRecordedMs - a.lastRecordedMs;
  } else if (a.tier === 2 || a.tier === 5) {
    // Least recently asked first.
    if (a.lastRecordedMs !== b.lastRecordedMs) return a.lastRecordedMs - b.lastRecordedMs;
  }
  if (a.ageMs !== b.ageMs) return a.ageMs - b.ageMs;
  return a.chain.id.localeCompare(b.chain.id);
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

export function selectResumeChains(
  session: ChatRecord,
  graph: GraphSnapshot,
  recallHistory: readonly RecallRecord[],
  pendingGap: PendingGap,
): RankedChainCandidate[] {
  const nodesById = new Map(graph.propositions.map(node => [node.id, node]));
  const latestByChain = lastRecallByChain(recallHistory);
  const messageIndex = buildMessageIndex(session.messages);
  const triggerIndex = messageIndex.get(pendingGap.triggerMessageId);
  if (triggerIndex === undefined || triggerIndex <= 0) return [];

  const gapBoundary = { triggerIndex, triggerTimestamp: pendingGap.triggerTimestamp };
  const candidates: RankedChainCandidate[] = [];

  for (const chain of graph.chains) {
    const reference = buildFrozenReference(chain, nodesById);
    if (!reference) continue;
    const anchors = resolveSessionAnchors(chain, session, nodesById, gapBoundary);
    if (!anchors.eligible) continue;

    const fragile = isFragileInSession(session.messages, anchors.indices, triggerIndex);
    const ageMs = anchors.timestamps.length > 0 ? Math.min(...anchors.timestamps) : parseTimestampMs(chain.createdAt);
    const lastRecord = latestByChain.get(chain.id) ?? null;
    const lastRecordedMs = lastRecord ? parseTimestampMs(lastRecord.timestamp) : 0;

    candidates.push({
      chain,
      reference,
      tier: tierOf(lastRecord, fragile),
      fragile,
      ageMs,
      lastRecord,
      lastRecordedMs,
      sourceChatId: session.id,
      sourceSessionTitle: session.title,
    });
  }

  candidates.sort(compareCandidates);
  return candidates.slice(0, MAX_RESUME_ITEMS);
}

function isOtherChatSource(chatId: string, currentChatId: string, graph: GraphSnapshot): boolean {
  if (!chatId || chatId === currentChatId) return false;
  if (Object.hasOwn(graph.fileSources, chatId)) return false;
  if (Object.hasOwn(graph.sessions, chatId)) return true;
  return false;
}

export function hasEligiblePriorChains(currentChatId: string, graph: GraphSnapshot): boolean {
  const nodesById = new Map(graph.propositions.map(node => [node.id, node]));
  for (const chain of graph.chains) {
    if (!chain.provenance.some(pt => isOtherChatSource(pt.chatId, currentChatId, graph))) continue;
    if (buildFrozenReference(chain, nodesById)) return true;
  }
  return false;
}

export function selectPriorChains(
  currentChatId: string,
  graph: GraphSnapshot,
  getSession: (chatId: string) => ChatRecord | null,
  recallHistory: readonly RecallRecord[],
): RankedChainCandidate[] {
  const nodesById = new Map(graph.propositions.map(node => [node.id, node]));
  const latestByChain = lastRecallByChain(recallHistory);
  const sessionCache = new Map<string, ChatRecord | null>();
  const loadSession = (chatId: string): ChatRecord | null => {
    if (!sessionCache.has(chatId)) {
      try { sessionCache.set(chatId, getSession(chatId)); }
      catch { sessionCache.set(chatId, null); }
    }
    return sessionCache.get(chatId) ?? null;
  };

  const candidates: RankedChainCandidate[] = [];

  for (const chain of graph.chains) {
    const otherChatIds = [...new Set(
      chain.provenance
        .map(pt => pt.chatId)
        .filter(chatId => isOtherChatSource(chatId, currentChatId, graph)),
    )];
    if (otherChatIds.length === 0) continue;

    const reference = buildFrozenReference(chain, nodesById);
    if (!reference) continue;

    let fragile = false;
    let earliestTimestamp = Number.POSITIVE_INFINITY;
    let earliestChatId = otherChatIds[0]!;

    for (const otherChatId of otherChatIds) {
      const otherSession = loadSession(otherChatId);
      if (!otherSession) continue;
      const anchors = resolveSessionAnchors(chain, otherSession, nodesById);
      if (anchors.indices.length > 0 && isFragileInSession(otherSession.messages, anchors.indices)) {
        fragile = true;
      }
      if (anchors.timestamps.length > 0) {
        const minTs = Math.min(...anchors.timestamps);
        if (minTs < earliestTimestamp) {
          earliestTimestamp = minTs;
          earliestChatId = otherChatId;
        }
      }
    }

    const ageMs = Number.isFinite(earliestTimestamp) ? earliestTimestamp : parseTimestampMs(chain.createdAt);
    const lastRecord = latestByChain.get(chain.id) ?? null;
    const lastRecordedMs = lastRecord ? parseTimestampMs(lastRecord.timestamp) : 0;
    const sourceSessionTitle = graph.sessions[earliestChatId] ?? loadSession(earliestChatId)?.title ?? earliestChatId;

    candidates.push({
      chain,
      reference,
      tier: tierOf(lastRecord, fragile),
      fragile,
      ageMs,
      lastRecord,
      lastRecordedMs,
      sourceChatId: earliestChatId,
      sourceSessionTitle,
    });
  }

  candidates.sort(compareCandidates);
  return candidates.slice(0, MAX_PRIOR_ITEMS);
}

export function formatLastRecorded(
  lastRecord: RecallRecord | null,
  nowMs: number,
): { outcome: RecallOutcome; daysSince: number } | "never asked" {
  if (!lastRecord) return "never asked";
  const ts = Date.parse(lastRecord.timestamp);
  const days = Number.isFinite(ts) ? Math.max(0, Math.round(((nowMs - ts) / MS_PER_DAY) * 10) / 10) : 0;
  return { outcome: lastRecord.outcome, daysSince: days };
}

export function formatAwayDuration(gapHours: number): string {
  if (gapHours >= 48) {
    const days = Math.round((gapHours / 24) * 10) / 10;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  const rounded = Math.round(gapHours * 10) / 10;
  return `${rounded} ${rounded === 1 ? "hour" : "hours"}`;
}

/** Find the learner's answer for a re-entry item without asking the model for a
 * tool-call id (models never see those ids). Considers only `ask_user_question`
 * calls posed after the brief/prior call that no earlier record has used, and
 * returns the earliest one the learner actually answered. */
export function findRecallAnswer(
  messages: readonly SessionMessage[],
  after: { sourceToolCallId: string; offeredAtMessageCount: number },
  usedQuestionToolCallIds: ReadonlySet<string>,
): AnswerLookupResult {
  // Locate the originating reentry_brief / reentry_prior call if persisted in messages.
  let sourcePosition: { messageIndex: number; contentIndex: number } | null = null;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!message) continue;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (let ci = 0; ci < message.content.length; ci++) {
        const block = message.content[ci];
        if (block && block.type === "toolCall" && block.id === after.sourceToolCallId) {
          sourcePosition = { messageIndex: i, contentIndex: ci };
          break;
        }
      }
    } else if (message.role === "toolResult" && message.toolCallId === after.sourceToolCallId) {
      sourcePosition = { messageIndex: i, contentIndex: Number.MAX_SAFE_INTEGER };
    }
  }

  const results = new Map<string, Extract<SessionMessage, { role: "toolResult" }>>();
  for (const message of messages) {
    if (message && message.role === "toolResult" && message.toolName === "ask_user_question" && !message.isError && !results.has(message.toolCallId)) {
      results.set(message.toolCallId, message);
    }
  }

  let latestState: "none" | "unanswered" | "dismissed" = "none";
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!message || message.role !== "assistant" || !Array.isArray(message.content)) continue;
    if (message.stopReason === "error" || message.stopReason === "aborted") continue;
    for (let ci = 0; ci < message.content.length; ci++) {
      const block = message.content[ci];
      if (!block || block.type !== "toolCall" || block.name !== "ask_user_question") continue;
      const posedAfterSource = sourcePosition
        ? i > sourcePosition.messageIndex || (i === sourcePosition.messageIndex && ci > sourcePosition.contentIndex)
        : i >= after.offeredAtMessageCount;
      if (!posedAfterSource || usedQuestionToolCallIds.has(block.id)) continue;

      const result = results.get(block.id);
      const details = result && isRecord(result.details) ? result.details : null;
      if (!details) {
        latestState = "unanswered";
        continue;
      }
      if (details.dismissed === true) {
        latestState = "dismissed";
        continue;
      }
      return {
        ok: true,
        questionToolCallId: block.id,
        answer: {
          text: extractAnswerText(details),
          viaIpad: details.via === "ipad",
          notebookAttached: Array.isArray(details.notebook) && details.notebook.length > 0,
        },
      };
    }
  }

  if (latestState === "dismissed") {
    return {
      ok: false,
      dismissed: true,
      error: 'The learner dismissed the re-entry question without answering. Call reentry_record with outcome "skipped" instead.',
    };
  }
  if (latestState === "unanswered") {
    return { ok: false, error: "The re-entry question has not been answered by the learner yet." };
  }
  return {
    ok: false,
    error: 'No ask_user_question has been posed for this item since the re-entry call. Ask the learner first, or record "skipped" if the learner chose to skip.',
  };
}

function extractAnswerText(details: Record<string, unknown>): string {
  if (typeof details.text === "string" && details.text.length > 0) return details.text;
  if (typeof details.other === "string" && details.other.length > 0) return details.other;
  if (Array.isArray(details.answers) && details.answers.length > 0) {
    const labels = details.answers
      .filter((entry): entry is Record<string, unknown> => isRecord(entry) && typeof entry.label === "string")
      .map(entry => entry.label as string);
    if (labels.length > 0) return labels.join(", ");
  }
  if (details.dontKnow === true) return "I don't know";
  return "";
}
