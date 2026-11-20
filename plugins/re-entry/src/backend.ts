import { randomBytes } from "node:crypto";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  FORMAT_VERSION,
  MAX_PROBER_RECORDS_PER_SESSION,
  PROBER_INSTRUCTIONS,
  TEACHER_INSTRUCTIONS,
  isFrozenReference,
  isRecallOutcome,
  isRecord,
  parseGapHoursInput,
  type OpenItem,
  type RecallRecord,
  type ReentryAgent,
  type ReentryRecordDetails,
} from "./contract.ts";
import {
  appendRecallRecord,
  emptySessionState,
  readRecallLog,
  readSettings,
  readState,
  saveSettings,
  writeState,
} from "./storage.ts";
import {
  currentPlanNodeOf,
  detectGap,
  findRecallAnswer,
  formatAwayDuration,
  formatLastRecorded,
  hasEligiblePriorChains,
  selectPriorChains,
  selectResumeChains,
} from "./logic.ts";

function newItemId(): string {
  return `re_${randomBytes(6).toString("hex")}`;
}

const EMPTY_PARAMETERS = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

const RECORD_PARAMETERS = {
  type: "object",
  properties: {
    itemId: {
      type: "string",
      minLength: 1,
      description: "The item id returned by reentry_brief or reentry_prior.",
    },
    outcome: {
      type: "string",
      enum: ["held", "partial", "missed", "skipped"],
      description: "Whether the learner's reasoning held, was partial, missed, or was skipped.",
    },
    note: {
      type: "string",
      maxLength: 500,
      description: "Optional short note about what held or broke.",
    },
  },
  required: ["itemId", "outcome"],
  additionalProperties: false,
} as const;

export function activate(ctx: PluginBackendContext): () => void {
  let disposed = false;
  const assertActive = () => {
    if (disposed || ctx.signal.aborted) throw new Error("Re-entry is disabled.");
  };

  function getOrCreateSessionState(state: ReturnType<typeof readState>, chatId: string) {
    let entry = state.sessions[chatId];
    if (!entry) {
      entry = emptySessionState();
      state.sessions[chatId] = entry;
    }
    return entry;
  }

  function createBriefTool(context: PluginToolContext): AgentTool<any> {
    return {
      name: "reentry_brief",
      label: "Re-entry brief",
      description: "Report how long the learner was away, where the lesson stood, and up to two earlier reasoning chains from this session to rebuild from memory.",
      parameters: EMPTY_PARAMETERS as never,
      execute: async (toolCallId, _input, signal) => {
        assertActive();
        if (signal?.aborted) throw new Error("Re-entry brief cancelled.");

        const state = readState(ctx.dataDirectory);
        const sessionState = getOrCreateSessionState(state, context.chatId);
        const pendingGap = sessionState.pendingGap;
        if (!pendingGap) {
          throw new Error("There is no unhandled re-entry gap for this session.");
        }

        const session = ctx.learning.getSession(context.chatId);
        if (!session) throw new Error(`Session "${context.chatId}" not found.`);
        if (session.kind === "practice") {
          throw new Error("Re-entry brief is only available in teaching sessions.");
        }

        const graph = ctx.learning.graph();
        const recallHistory = readRecallLog(ctx.dataDirectory);
        const selected = selectResumeChains(session, graph, recallHistory, pendingGap);
        const planNode = currentPlanNodeOf(session);
        const nowIso = new Date().toISOString();
        const gapHoursRounded = Math.round(pendingGap.gapHours * 10) / 10;

        // Items from an earlier re-entry that were never recorded are dropped:
        // their chains stay eligible and are ranked again below.
        sessionState.openItems = sessionState.openItems.filter(item => item.agent !== "teacher");

        const items = selected.map(candidate => {
          const itemId = newItemId();
          const openItem: OpenItem = {
            itemId,
            chainId: candidate.chain.id,
            agent: "teacher",
            trigger: "resume",
            gapHours: gapHoursRounded,
            reference: candidate.reference,
            sourceToolCallId: toolCallId,
            offeredAtMessageCount: session.messages.length,
            createdAt: nowIso,
          };
          sessionState.openItems.push(openItem);
          return {
            itemId,
            conclusion: candidate.reference.conclusion,
            referencePremises: candidate.reference.premises,
          };
        });

        sessionState.pendingGap = null;
        if (!sessionState.handledGapMessageIds.includes(pendingGap.triggerMessageId)) {
          sessionState.handledGapMessageIds.push(pendingGap.triggerMessageId);
        }
        writeState(ctx.dataDirectory, state);

        const payload = {
          awayHours: gapHoursRounded,
          awayDuration: formatAwayDuration(pendingGap.gapHours),
          whereLessonStood: planNode,
          items,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          details: payload,
        };
      },
    };
  }

  function createPriorTool(context: PluginToolContext): AgentTool<any> {
    return {
      name: "reentry_prior",
      label: "Re-entry prior chains",
      description: "List up to 12 reasoning chains taught in earlier sessions and what was last recorded on each, so you can cold-recheck up to two that the new goal depends on.",
      parameters: EMPTY_PARAMETERS as never,
      execute: async (toolCallId, _input, signal) => {
        assertActive();
        if (signal?.aborted) throw new Error("Re-entry prior cancelled.");

        const state = readState(ctx.dataDirectory);
        const sessionState = getOrCreateSessionState(state, context.chatId);
        if (sessionState.priorCalled) {
          throw new Error("reentry_prior has already been called in this session.");
        }

        const session = ctx.learning.getSession(context.chatId);
        const graph = ctx.learning.graph();
        const recallHistory = readRecallLog(ctx.dataDirectory);
        const selected = selectPriorChains(context.chatId, graph, id => ctx.learning.getSession(id), recallHistory);
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        const items = selected.map(candidate => {
          const itemId = newItemId();
          const openItem: OpenItem = {
            itemId,
            chainId: candidate.chain.id,
            agent: "prober",
            trigger: "new-session",
            gapHours: null,
            reference: candidate.reference,
            sourceToolCallId: toolCallId,
            offeredAtMessageCount: session?.messages.length ?? 0,
            createdAt: nowIso,
          };
          sessionState.openItems.push(openItem);
          return {
            itemId,
            conclusion: candidate.reference.conclusion,
            referencePremises: candidate.reference.premises,
            sourceSessionTitle: candidate.sourceSessionTitle,
            lastRecorded: formatLastRecorded(candidate.lastRecord, nowMs),
          };
        });

        sessionState.priorCalled = true;
        writeState(ctx.dataDirectory, state);

        const payload = { items };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          details: payload,
        };
      },
    };
  }

  function createRecordTool(context: PluginToolContext): AgentTool<any> {
    return {
      name: "reentry_record",
      label: "Record re-entry result",
      description: "Record the recall outcome for an open re-entry item after the learner answers (or skips) your ask_user_question. For held, partial and missed, the learner's answer is read from the transcript: the earliest answered ask_user_question posed since the re-entry call that has not been recorded yet. Ask and record one item at a time.",
      parameters: RECORD_PARAMETERS as never,
      execute: async (_toolCallId, rawInput, signal) => {
        assertActive();
        if (signal?.aborted) throw new Error("Re-entry record cancelled.");

        if (!isRecord(rawInput)) throw new Error("Invalid reentry_record input.");
        const itemId = typeof rawInput.itemId === "string" ? rawInput.itemId.trim() : "";
        if (!itemId) throw new Error("itemId is required.");
        if (!isRecallOutcome(rawInput.outcome)) {
          throw new Error('outcome must be one of "held", "partial", "missed", or "skipped".');
        }
        const outcome = rawInput.outcome;
        const rawNote = rawInput.note;
        if (rawNote !== undefined && typeof rawNote !== "string") {
          throw new Error("note must be a string.");
        }
        const note = rawNote && rawNote.trim().length > 0 ? rawNote.trim() : null;

        const state = readState(ctx.dataDirectory);
        const sessionState = state.sessions[context.chatId];
        const openIndex = sessionState
          ? sessionState.openItems.findIndex(item => item.itemId === itemId && item.agent === context.agent)
          : -1;
        if (!sessionState || openIndex < 0) {
          throw new Error(`Unknown or already-closed re-entry item "${itemId}".`);
        }

        const item = sessionState.openItems[openIndex]!;
        if (!isFrozenReference(item.reference)) {
          throw new Error(`Re-entry item "${itemId}" has no frozen reference and cannot be recorded.`);
        }

        const recallHistory = readRecallLog(ctx.dataDirectory);

        let questionToolCallId: string | null = null;
        let answer = null;

        if (outcome !== "skipped") {
          if (item.agent === "prober") {
            const proberCount = recallHistory.filter(
              entry => entry.chatId === context.chatId && entry.agent === "prober" && entry.outcome !== "skipped",
            ).length;
            if (proberCount >= MAX_PROBER_RECORDS_PER_SESSION) {
              throw new Error(`At most ${MAX_PROBER_RECORDS_PER_SESSION} non-skipped prober re-entry checks may be recorded per session.`);
            }
          }

          const session = ctx.learning.getSession(context.chatId);
          if (!session) throw new Error(`Session "${context.chatId}" not found.`);

          // One answer backs one record: ids already used in this session are excluded.
          const usedIds = new Set<string>();
          for (const entry of recallHistory) {
            if (entry.chatId === context.chatId && entry.questionToolCallId) usedIds.add(entry.questionToolCallId);
          }
          const lookup = findRecallAnswer(session.messages, {
            sourceToolCallId: item.sourceToolCallId,
            offeredAtMessageCount: item.offeredAtMessageCount,
          }, usedIds);
          if (!lookup.ok) {
            throw new Error(lookup.error);
          }

          questionToolCallId = lookup.questionToolCallId;
          answer = lookup.answer;
        }

        const record: RecallRecord = {
          version: FORMAT_VERSION,
          timestamp: new Date().toISOString(),
          chatId: context.chatId,
          agent: context.agent as ReentryAgent,
          trigger: item.trigger,
          gapHours: item.trigger === "resume" ? item.gapHours : null,
          itemId: item.itemId,
          chainId: item.chainId,
          reference: item.reference,
          questionToolCallId,
          answer,
          outcome,
          note,
        };

        appendRecallRecord(ctx.dataDirectory, record);
        sessionState.openItems.splice(openIndex, 1);
        writeState(ctx.dataDirectory, state);

        const details: ReentryRecordDetails = {
          itemId: item.itemId,
          chainId: item.chainId,
          outcome,
          conclusionName: item.reference.conclusion.name,
          note,
        };
        const summary = `Recorded ${outcome} for "${item.reference.conclusion.name}"${note ? ` (${note})` : ""}.`;
        return {
          content: [{ type: "text", text: summary }],
          details,
        };
      },
    };
  }

  const unregisterTeacherInstructions = ctx.registerInstructions({
    agents: ["teacher"],
    text: TEACHER_INSTRUCTIONS,
  });
  const unregisterProberInstructions = ctx.registerInstructions({
    agents: ["prober"],
    text: PROBER_INSTRUCTIONS,
  });

  const unregisterTeacherTools = ctx.registerTools({
    agents: ["teacher"],
    create(context) {
      assertActive();
      const session = ctx.learning.getSession(context.chatId);
      if (!session || session.kind === "practice") return [];

      const settings = readSettings(ctx.dataDirectory);
      const state = readState(ctx.dataDirectory);
      const sessionState = getOrCreateSessionState(state, context.chatId);

      const gap = detectGap(session.messages, settings.gapHours, sessionState);
      if (gap.newlyDetected && gap.pendingGap) {
        sessionState.pendingGap = gap.pendingGap;
        writeState(ctx.dataDirectory, state);
      }

      const tools: AgentTool<any>[] = [];
      if (sessionState.pendingGap) {
        tools.push(createBriefTool(context));
      }
      if (sessionState.openItems.some(item => item.agent === "teacher")) {
        tools.push(createRecordTool(context));
      }
      return tools;
    },
  });

  const unregisterProberTools = ctx.registerTools({
    agents: ["prober"],
    create(context) {
      assertActive();
      const session = ctx.learning.getSession(context.chatId);
      if (session?.kind === "practice") return [];

      const state = readState(ctx.dataDirectory);
      const sessionState = state.sessions[context.chatId];
      const tools: AgentTool<any>[] = [];

      if (!sessionState?.priorCalled) {
        const graph = ctx.learning.graph();
        if (hasEligiblePriorChains(context.chatId, graph)) {
          tools.push(createPriorTool(context));
        }
      }
      if (sessionState?.openItems.some(item => item.agent === "prober")) {
        tools.push(createRecordTool(context));
      }
      return tools;
    },
  });

  const unregisterGetSettings = ctx.handle("get-settings", () => {
    assertActive();
    const settings = readSettings(ctx.dataDirectory);
    return { gapHours: settings.gapHours, revision: settings.revision };
  });

  const unregisterSetGapHours = ctx.handle("set-gap-hours", input => {
    assertActive();
    const gapHours = parseGapHoursInput(input);
    const saved = saveSettings(ctx.dataDirectory, gapHours);
    const view = { gapHours: saved.gapHours, revision: saved.revision };
    ctx.events.emit("settings-changed", view);
    return view;
  });

  return () => {
    if (disposed) return;
    disposed = true;
    unregisterSetGapHours();
    unregisterGetSettings();
    unregisterProberTools();
    unregisterTeacherTools();
    unregisterProberInstructions();
    unregisterTeacherInstructions();
  };
}
