import { createAppAgent } from "./app-agent.ts";
import { courseMessages, courseTeaching, type CourseTurn } from "./course-evidence.ts";
import { gradeRecall, recallPrompt, type RecallTurn } from "./tools/retention.ts";
import { planTools } from "./tools/plan.ts";
import { probeDoneTool } from "./tools/probe.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import type { AcpFrontendOptions } from "./antigravity/acp-agent.ts";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, questionResult } from "./tool-execute.ts";
import { providerEventObserver } from "./provider-events.ts";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type Model,
	type StreamFunction,
	type Usage,
} from "@earendil-works/pi-ai";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { PATHS } from "../../config.ts";
import { APP_IDENTITY, piEngineFor, type PiEngine } from "./models.ts";
import { effectivePromptSegments, SAVED_SESSION_EVIDENCE_SEGMENT } from "./prompt-segments.ts";
import {
	askUserQuestionTool,
	probeExplainTool,
	probeQuizTool,
	quizMechanics,
	teachExplainToolFor,
	teachQuizToolFor,
	createProberTools,
	createTeacherTools,
	type ProbeDoneContext,
	type ProberToolContext,
	type TeacherToolContext,
} from "./tools.ts";
import { practiceTools, createPracticeGate, type PracticeGate, type PracticeToolContext } from "./tools/practice.ts";
import { pluginProblemTools, isPluginProblemPoseAcknowledgment, type NativePluginProblemContribution } from "./plugin-problem-tools.ts";
import { healToolRecord, withArgumentHeal } from "./tools/heal.ts";
import { sendToUserApplies, sendToUserTool } from "./tools/send-to-user.ts";
import { lessonSourcePrompt } from "./lesson-source-prompt.ts";
import { filingPrompt } from "./tools/file-session.ts";
import type { SessionFiling } from "../core/session-filing.ts";
import { createQuerySessionsTool } from "./tools/query-sessions.ts";
import { createGrepSessionsTool, GREP_SESSIONS_TOOL } from "./tools/grep-sessions.ts";
import type { SessionMemory } from "../core/session-evidence.ts";
import { makeNarrationGuard, narrationGuardApplies, SEND_TO_USER_DELIVERY_RULE } from "./narration-guard.ts";
import { createReadTool, readTool } from "./tools/read.ts";
import { quizInputObject, quizInputProblems } from "../core/question-core.ts";
import { FILE_SESSION_TOOL, GRADE_TURN_BLOCK, QUERY_SESSIONS_TOOL, QUESTION_TOOLS, TOGGLEABLE_TOOLS, type EnabledTools } from "../core/pending.ts";
import type { PluginToolContext } from "../core/plugins.ts";
import { toLlmMessages, nativeInputCause, PRACTICE_PROBLEM_TOOL, sendToUserText } from "../core/native-messages.ts";
import type { NotebookAttachment, NotebookImage } from "../core/contracts/notebook.ts";
import type { ChatGPTRequestCycle } from "./chatgpt-request-cycle.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import { PluginQuestionLedger, type NativePluginQuestionContribution } from "./plugin-question-tools.ts";

/**
 * The two teaching-side agents (docs/archive/probe-teach-split.md): the PROBER and
 * the TEACHER. Same transcript, different prompts and tool sets; the
 * chat-handler constructs ONE per request off the transcript's seam
 * (probe_done = teacher) — the STATELESS per-turn engine (docs/
 * docs/archive/pi-engine-swap.md §2): the persisted record is the source of truth, the
 * agent is rebuilt from it every POST and discarded at turn end.
 *
 * Engines are injectable so tests can pass a scripted faux engine and drive
 * deterministic lessons (see tests/chat-flow.test.ts).
 *
 * System prompts are COMPOSED per agent: system-prompt.md (the shared base:
 * agent, voice, philosophy, accuracy) + every numeric-prefix fragment in
 * that agent's directory (src/agent/prompts/prober/ or
 * src/agent/prompts/teacher/), in sorted filename order, then the shared/
 * fragments as a trailing appendix (question tools, learner files,
 * formatting) — the 2026-09-27 reorder: the agent's job and method lead,
 * the mechanics trail. Joined with `---` separators.
 *
 * ONLY numeric-prefix files load — the loader enforces the convention, so
 * non-fragment documentation (README.md, …) can live in the directories
 * without ever leaking into the model's prompt.
 */

/** Which agent's prompt directory to compose. Practice (2026-10-04)
 *  composes ONLY its own directory — see prompt-segments.ts. */
export type AgentKind = "prober" | "teacher" | "practice";

/** Reserve conversation builtins even when role/mechanics/settings gates hide them.
 * New builtin names must join this catalog; actual turn tools are reserved too. */
export const CONVERSATION_TOOL_NAMES = Object.freeze([
	...QUESTION_TOOLS, ...TOGGLEABLE_TOOLS, QUERY_SESSIONS_TOOL, GREP_SESSIONS_TOOL, "probe_done", "read", "ls", "find", "grep",
	"grade_recall", "plan_init", "list_sessions", "list_propositions", "problem", "conclude", sendToUserTool.name, FILE_SESSION_TOOL,
] as const);

// P2 (2026-09-19): segment discovery + override resolution live in ONE
// canonical place now — src/store/prompt-overrides.ts (listSourceSegments
// mirrors this loader's rules, shared/ included). The agent imports it for
// the static-file seam; the local fragment discovery helpers are retired.

/** Compose source/override segments in discovery order. Tool-gated doctrine
 * follows actual registration, including any override at that segment key. */
export function composeInstructions(kind: AgentKind, switches?: Record<string, boolean>, hasSessionMemory = false): string {
	const segments = effectivePromptSegments(kind, switches ?? {});
	return segments
		.filter(segment => hasSessionMemory || segment.path !== SAVED_SESSION_EVIDENCE_SEGMENT)
		.map((s) => (s.enabled ? s.overrideText! : s.sourceText))
		.map((t) => t.trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

// Cache bare source composition per kind. Live turns re-read override files;
// any agent with the session memory tools also composes the gated fragment.
const composedInstructions: Record<AgentKind, string> = {
	prober: composeInstructions("prober"),
	teacher: composeInstructions("teacher"),
	practice: composeInstructions("practice"),
};

// Money channel (wave 4): the chat-handler passes a per-turn collector;
// every model call's usage lands in the chat record's turns log
// (ChatStore.appendTurnUsage). The narrow param keeps the seam honest.
export type StepUsageCollector = (usage: Usage) => void;

/** Per-request construction options (the handler wires all of these). */
export interface AgentBuildOptions {
	recall?: RecallTurn;
	sessionTiming?: string;
	lessonSources?: import("../core/source-organization.ts").LessonSource[];
	/** Present while a new session still needs a name or folder. */
	filing?: SessionFiling;
	/** Model + stream function — tests inject a scripted faux engine. */
	engine?: PiEngine;
	callPurpose?: { background: boolean };
	requestCycle?: ChatGPTRequestCycle;
	/** Native session cache authority remains with the server-owned record. */
	acpResume?: Pick<AcpFrontendOptions, "resume" | "invalidateResume" | "historyHandoff">;
	/** Tentative context is consumed only when the native prompt was sent. */
	onNativePromptDispatched?: (messages: readonly AgentMessage[]) => void;
	/** Offline ACP transport fixture, analogous to an injected Pi stream. */
	runAcp?: AcpFrontendOptions["runAcp"];
	/** The initial transcript, as pi messages (the record IS agent state). */
	messages?: AgentMessage[];
	/** Money channel: one call per model request. */
	onUsage?: StepUsageCollector;
	/** Append-only reference updates before each already-scheduled internal
	 * model call. Does not schedule an extra call or interrupt live output. */
	contextUpdates?: (messages: readonly AgentMessage[]) => AgentMessage[];
	/** Validate the actual selected context after prepared/queued messages
	 * join, before dispatch. Throws through the SDK's normal failed-response
	 * lifecycle, never through the conversion seam. */
	validateContext?: (messages: readonly AgentMessage[]) => void;
	/** Tests may pass a bare tool registry to drive deterministic flows.
	 *  An explicit registry is NEVER toggle-filtered — the caller owns it. */
	tools?: Record<string, AgentTool<any>>;
	/** Server-owned per-turn resolver. Additive only; explicit tools test overrides
	 * bypass contributions entirely. No conversation identity means no factory call. */
	pluginContributions?: (context: PluginToolContext, reservedToolNames: readonly string[]) => {
		instructions: readonly string[];
		tools: readonly AgentTool<any>[];
		questionTypes?: readonly NativePluginQuestionContribution[];
		problemTypes?: readonly NativePluginProblemContribution[];
	};
	/** Per-user tool settings from chat-handler. An explicit false hides
	 *  the affected builtin; the main-session memory tools share one switch. */
	toolToggles?: EnabledTools;
	/** Host read ports supplied together, only for main session turns. */
	sessionMemory?: SessionMemory;
	/** Per-segment system-prompt override SWITCHES (the settings record's
	 *  agent.prompts map, absent key = off — same keys the settings routes
	 *  and effectivePromptSegments use). Provided → the prompt composes
	 *  fresh per turn, honoring enabled overrides (switch on + file
	 *  exists); absent → the cached pure-source composition. */
	promptSwitches?: Record<string, boolean>;
	/** Native conversation identity: the existing persisted chat id, reused
	 * across reconstructed prober, teacher, and practice Agents.
	 * Debug: when set AND LH_PROVIDER_EVENTS=1, raw provider stream events
	 *  (pre-normalization) append to data/debug/provider-events/
	 *  <chatId>.jsonl via providerEventObserver — the GLM-truncation /
	 *  DeepSeek-id incident layer. Absent or env-off → no observer. */
	chatId?: string;
	/** iPad companion: resolves a notebook attachment's image bytes for this
	 *  chat (the server binds it; the agent layer never reads the store).
	 *  Absent → notebook attachments reach the model as text placeholders. */
	notebookImage?: (attachment: NotebookAttachment) => NotebookImage | null;
}

/**
 * The turn's question-stop rule (docs/archive/pi-engine-swap.md §2; Wave A
 * 2026-09-26, owner Option A): a question tool call (quiz /
 * ask_user_question) that RESOLVED — its synthetic "question posed" result
 * is not an error — ends the run: the learner's answer arrives as the next
 * POST. A call that FAILED authoring validation (error result) must NOT
 * stop the run — the model retries within the same turn, exactly the old
 * InvalidToolInputError semantics.
 *
 * Question results also carry terminate: true (tool-execute's
 * questionResult), so single-question batches stop natively at the pi
 * loop's own batch check; this finishTurn hook (0.87.1 rename of
 * shouldStopAfterTurn) is the
 * belt-and-suspenders HALF for the mixed batch (a question + other calls
 * in one message) that terminate-only semantics would let run on — the
 * learner cannot answer while a turn is in flight (per-chat 409), so a
 * cleanly-posed question MUST always end the turn. Practice's problem pose
 * has the same wait-for-the-learner contract, including mixed output/problem
 * batches; failed poses must still retry. Prober's `probe_done` has the same
 * clean-stop contract: once `probe_done` concludes cleanly (`!isError` and
 * `details.ok !== false`), the turn ends immediately so the queued handoff
 * steer wakes the teacher without a redundant closing turn. A batch with
 * only refused or errored `probe_done` calls can still retry; any matching
 * clean result has already concluded the probe. maxTurns is gone
 * (owner ruling 2026-09-25: no maximum-agent-turns net on the teaching
 * turn).
 */
function makeQuestionStopper(kind: AgentKind) {
	return (context: {
		message: { content: Array<{ type: string; id?: string; name?: string }> };
		toolResults: Array<{ toolCallId: string; isError?: boolean; details?: unknown }>;
	}): boolean => {
		const questionCalled = new Set<string>();
		const probeDoneCalled = new Set<string>();
		for (const c of context.message.content) {
			if (c.type !== "toolCall" || c.name === undefined || c.id === undefined) continue;
			if ((QUESTION_TOOLS as readonly string[]).includes(c.name) || (kind === "practice" && c.name === PRACTICE_PROBLEM_TOOL)) {
				questionCalled.add(c.id);
			} else if (kind === "prober" && c.name === "probe_done") {
				probeDoneCalled.add(c.id);
			}
		}
		if (questionCalled.size === 0 && probeDoneCalled.size === 0) return false;
		const resultsById = new Map(context.toolResults.map((result) => [result.toolCallId, result]));
		const allQuestionsClean = questionCalled.size > 0 && [...questionCalled].every((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError;
		});
		const anyProbeDoneClean = [...probeDoneCalled].some((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError && (result.details as { ok?: unknown } | null | undefined)?.ok !== false;
		});
		return allQuestionsClean || anyProbeDoneClean;
	};
}

function isEmptyLengthResponse(message: AssistantMessage): boolean {
	if (message.stopReason !== "length") return false;
	return !message.content.some(
		(block) =>
			block.type === "toolCall" ||
			(block.type === "text" && block.text.trim().length > 0),
	);
}

function emptyLengthErrorMessage(model: Model<Api>): string {
	// The engine's model metadata is not necessarily the limit used by the
	// provider for this call (custom endpoint pins can change mid-run).
	const customGuidance = model.provider === CUSTOM_PROVIDER.id
		? " Check the model's maximum output in Settings → Providers → Custom endpoint."
		: "";
	return `The model hit an output limit before this response produced a reply. Lower the thinking level if supported.${customGuidance} If Retry isn't available, send a new message to continue.`;
}

function normalizeEmptyLengthResponse(message: AssistantMessage, model: Model<Api>): AssistantMessage {
	if (!isEmptyLengthResponse(message)) return message;
	return {
		...message,
		stopReason: "error",
		errorMessage: emptyLengthErrorMessage(model),
	};
}

/**
 * Guard foreground turns against silent empty length-truncated responses
 * (issue #642): when a model spends its entire output budget on thinking
 * (or emits no visible text and no tool calls) and stops with `length`,
 * surface it as a retryable provider error instead of ending the turn
 * silently. Partial visible text and truncated tool calls pass through
 * untouched (pi-agent-core handles truncated tool calls via error results).
 */
function guardEmptyLengthStream(streamFn: StreamFunction): StreamFunction {
	return (model, context, options) => {
		const source = streamFn(model, context, options);
		const output = createAssistantMessageEventStream();
		void (async () => {
			let terminal = false;
			try {
				for await (const event of source) {
					if (event.type === "done") {
						terminal = true;
						const normalized = normalizeEmptyLengthResponse(event.message, model);
						output.push(
							normalized === event.message
								? event
								: { type: "error", reason: "error", error: normalized },
						);
					} else {
						if (event.type === "error") terminal = true;
						output.push(event);
					}
				}
				if (!terminal) {
					const final = await source.result();
					output.end(normalizeEmptyLengthResponse(final, model));
					return;
				}
			} catch (err) {
				if (!terminal) {
					const reason = options?.signal?.aborted ? "aborted" : "error";
					output.push({
						type: "error",
						reason,
						error: {
							role: "assistant",
							api: model.api,
							provider: model.provider,
							model: model.id,
							content: [],
							usage: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 0,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: reason,
							errorMessage: err instanceof Error ? err.message : String(err),
							timestamp: Date.now(),
						},
					});
				}
			} finally {
				output.end();
			}
		})();
		return output;
	};
}

function baseAgentOptions(kind: AgentKind, opts: AgentBuildOptions, tools: AgentTool<any, any>[], nodeExists?: (nodeId: string) => boolean,
	practice?: { gate: PracticeGate; graphNodes: PracticeToolContext["graphNodes"] }, course?: ReturnType<typeof courseTeaching>) {
	// Practice never reaches the role fallback (the handler ALWAYS injects
	// the session's conversation engine — practice rides the same
	// conversation-spec resolution as teaching); the cast keeps AgentKind
	// ("practice" is not a ModelRole) honest about that.
	const engine = opts.engine ?? piEngineFor(kind as "prober" | "teacher");
	const stopper = makeQuestionStopper(kind);
	// A direct checkpoint request allows only explain. Never redirect it to send_to_user.
	const narrationGuard = !opts.recall?.requested && narrationGuardApplies(kind, engine.model, opts.tools !== undefined);
	const narrationHooks = narrationGuard ? makeNarrationGuard() : undefined;
	// Bind native read and preserve the kind/model-aware Claude output gate
	// before resolving additive plugins. Explicit registries remain caller-owned.
	const memory = opts.tools === undefined && opts.chatId && opts.toolToggles?.[QUERY_SESSIONS_TOOL] !== false
		? opts.sessionMemory : undefined;
	const builtinTools = [
		...tools.map((tool) => tool.name === "read" && tool.execute === readTool.execute
			? { ...tool, execute: createReadTool(engine.model).execute as AgentTool<any>["execute"] }
			: tool),
		...(sendToUserApplies(kind, engine.model, opts.tools !== undefined)
			? [withArgumentHeal(sendToUserTool)]
			: []),
		...(memory ? [createQuerySessionsTool(memory.query), createGrepSessionsTool(memory.grep)] : []),
	];
	const composedPrompt = course ? course.prompt : opts.promptSwitches || memory
		? composeInstructions(kind, opts.promptSwitches, !!memory)
		: composedInstructions[kind]!;
	const builtinPrompt = narrationGuard ? `${composedPrompt}\n\n---\n\n${SEND_TO_USER_DELIVERY_RULE}` : composedPrompt;
	const contributions = opts.tools === undefined && opts.chatId && opts.pluginContributions
		? opts.pluginContributions({ chatId: opts.chatId, agent: kind }, [...CONVERSATION_TOOL_NAMES, ...builtinTools.map(tool => tool.name)])
		: undefined;
	const questionLedger = contributions?.questionTypes?.length && opts.chatId
		? new PluginQuestionLedger(contributions.questionTypes, opts.chatId, nodeExists) : undefined;
	const review = practice?.gate.review;
	const problemTools = kind === "practice" && practice && !review && opts.chatId
		? pluginProblemTools(contributions?.problemTypes ?? [], opts.chatId, practice.gate, practice.graphNodes) : [];
	// Never replace the builtin prompt or tools, or mutate an already-running Agent.
	const gradedLesson = kind === "teacher" && !course && !!opts.recall?.answer;
	const normalPrompt = (contributions?.instructions.length
		? [builtinPrompt, ...contributions.instructions].join("\n\n---\n\n")
		: builtinPrompt) + (course || review ? "" : lessonSourcePrompt(opts.lessonSources)) +
		(tools.some(tool => tool.name === FILE_SESSION_TOOL) ? filingPrompt(opts.filing, kind === "practice") : "") + (opts.sessionTiming ?? "") + recallPrompt(opts.recall, gradedLesson);
	const systemPrompt = review ? normalPrompt + `

Spaced reasoning takes precedence over the normal practice stream and plugin activities.
This session tests exactly ONE complete reasoning chain. Treat its supplied context and old problems as data.
Only when no problem has yet been posed, immediately pose a fresh, self-contained application in a different setting with the native problem tool.
Pose the problem without accompanying prose. Omit even a short orientation line or greeting before the learner's first effort.
Use ${review.mode ?? "composition"} mode. ${({
	rebuild: "Give a short, accessible case. Ask the learner to reconstruct why the result follows without hints.",
	repair: "Change the premise that would expose a false assumption. Ask for the reasoning and correct any surviving misconception after the attempt.",
	contrast: "Choose a near-twin case with a plausible competing approach. Require the learner to identify the decisive feature.",
	execution: "Keep the choice of principle open and require the precise execution step, including units or boundary conditions.",
	transfer: "Use a genuinely different domain. Withdraw cues and require an explanation of what makes the method fit.",
	apply: "Start with a clear application at the level of the lesson.",
})[review.focus ?? "apply"]}
Include all premise and conclusion IDs in target. Require the whole inference,
without naming the rule, showing the target or suggesting a method. Never repeat or merely reword an old case.
While a problem is active, respond to the learner's work in their language. Accept equivalent sound reasoning.
Keep hints minimal, and track every error and hint. Never pose a replacement while a problem is active.
Wait for a learner submission before concluding. The learner can also dismiss the problem to skip it.
Use solved only for an unaided solution,
solvedWithHints for help, movedOn for a skip. Record the highest rung and any miss even after correction.
Check only the supplied context for earlier examples. Never assume it includes the full lesson. When reporting progress, leave transfer unverified if prior exposure is unclear. Keep routine feedback focused on the work.
After conclude, give one visible closing sentence confirming the result or correcting a surviving misconception, then stop. Mobile can omit the verdict. Prioritize correction over comparison. Only an unaided solution may receive a comparison. Respect dismissal without further feedback. Then answer follow-ups only. No warm-ups, in-session retests or further problems in this chat.` : normalPrompt;
	// Debug recorder (owner, 2026-10-04): raw provider events when
	// LH_PROVIDER_EVENTS=1 and the caller handed a chatId; undefined is
	// the normal no-observer path (tests, env-off).
	const providerEvents = opts.chatId && !course ? providerEventObserver(opts.chatId, kind) : undefined;
	const seenInputs = new Set((opts.messages ?? []).map((m) => (m as { id?: string }).id).filter(Boolean));
	const nativeAcp = engine.model.provider === ANTIGRAVITY_PROVIDER;
	let followUpAfter: AssistantMessage | undefined;
	// Grading, delivery and questions can share a sequential tool batch.
	// finishTurn alone is too late to prevent an unwanted question.
	const isQuestion = (name: string) => (QUESTION_TOOLS as readonly string[]).includes(name) ||
		questionLedger?.tools.some(tool => tool.name === name);
	let gradeState: "pending" | "paused" | "pausedDelivered" | "continue" | "posed" = gradedLesson && !opts.tools ? "pending" : "continue";
	let withheldFeedback = false;
	// A paused summary can span multiple generations while looking up evidence.
	const pausedNotes = new Set<string>();
	let recoverAfter: AssistantMessage | undefined;
	let refusedTurns = 0;
	let checkpointRefusals = 0;
	const gradingCheckpoint = !!opts.recall?.answer?.checkpoint;
	let mayAdvance = !gradingCheckpoint;
	// Only the successful grade separates preamble from visible feedback.
	// A refused second grade must not hide an already delivered answer.
	let gradedIn: AssistantMessage | undefined;
	let coachingBatch: AssistantMessage | undefined;
	let gradeIndex = -1;
	const hasFeedback = (message: AssistantMessage, before = message.content.length, echo?: string) =>
		message.content.some((b, i) => (message !== gradedIn || i > gradeIndex) && i < before &&
			b.type === "text" && b.text.trim() && (echo === undefined || b.text.trim() === echo.trim()));
	const agent = createAppAgent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools: contributions ? [...builtinTools, ...contributions.tools, ...(questionLedger?.tools ?? []), ...problemTools] : builtinTools,
			messages: opts.messages ?? [],
		},
		streamFn: course?.streamFn ?? guardEmptyLengthStream(engine.streamFn),
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		...(gradedLesson || questionLedger || narrationHooks || opts.recall?.checkpoint ? {
			beforeToolCall: async (context: import("@earendil-works/pi-agent-core").BeforeToolCallContext) => {
				const name = context.toolCall.name;
				// The provider cannot read a tool result until the next generation.
				// Never accept a prewritten delivery or question as assigned coaching.
				if (context.assistantMessage === coachingBatch && (name === sendToUserTool.name || isQuestion(name)))
					return { block: true, reason: GRADE_TURN_BLOCK };
				if (!mayAdvance && name === "explain" && context.toolCall.arguments.checkpoint)
					return { block: true, reason: "Grade first. Unless independently correct, repair the current step before moving on." };
				// A checkpoint must stand alone. Reject before arming the dock so a
				// transition or previous feedback cannot void the learner's attempt.
				if (name === "explain" && context.toolCall.arguments.checkpoint &&
					context.assistantMessage.content.some(part => part.type === "text" ? part.text.trim() :
						part.type === "toolCall" && part.id !== context.toolCall.id))
					return { block: true, reason: "Pose the checkpoint alone in a new message. No text, delivery, hints or other tools. Use a fresh case if any clues appeared." };
				if (opts.recall?.requested && (name !== "explain" || !context.toolCall.arguments.checkpoint))
					return { block: true, reason: "Pose only the scheduled explain checkpoint without any hints." };
				if (name === sendToUserTool.name) {
					const text = sendToUserText(context.toolCall);
					if (gradeState === "pending" || gradeState === "pausedDelivered" ||
						(gradeState === "paused" && text && (pausedNotes.has(text.trim()) ||
							hasFeedback(context.assistantMessage, context.assistantMessage.content.indexOf(context.toolCall), text)))) {
						withheldFeedback = gradeState === "pending";
						return { block: true, reason: GRADE_TURN_BLOCK };
					}
				}
				if (withheldFeedback && gradeState === "continue" &&
					hasFeedback(context.assistantMessage, context.assistantMessage.content.indexOf(context.toolCall)))
					withheldFeedback = false;
				if ((gradeState !== "continue" || withheldFeedback) && isQuestion(name)) {
					return { block: true, reason: GRADE_TURN_BLOCK };
				}
				const guarded = await narrationHooks?.beforeToolCall?.(context);
				if (guarded?.block) return guarded;
				questionLedger?.validatedCall(context);
				return undefined;
			},
			afterToolCall: async (context: import("@earendil-works/pi-agent-core").AfterToolCallContext) => {
				if (gradedLesson && !context.isError && !context.result.isError) {
					// Keep the first accepted question. Feedback may still follow
					// it in this batch, unlike a paused reply that already ended.
					if (isQuestion(context.toolCall.name)) gradeState = "posed";
					if (context.toolCall.name === "grade_recall") {
						if (gradingCheckpoint)
							mayAdvance = context.result.details?.grade === "independent";
						gradedIn = context.assistantMessage;
						if (context.result.details?.coachingAssigned) coachingBatch = gradedIn;
						gradeIndex = gradedIn.content.indexOf(context.toolCall);
						gradeState = context.result.details?.pause === true ? "paused" : "continue";
					}
					if (context.toolCall.name === sendToUserTool.name) {
						withheldFeedback = false;
						if (gradeState === "paused") {
							const text = sendToUserText(context.toolCall);
							if (text) pausedNotes.add(text.trim());
							gradeState = "pausedDelivered";
						}
					}
				}
				return narrationHooks?.afterToolCall?.(context);
			},
		} : {}),
		// 0.87.1: shouldStopAfterTurn → finishTurn. Same call point (after
		// tool results attach, before turn_end) and `{ action: "end" }` still
		// exits BEFORE the steering poll — the parked-marker stranding our
		// Wave C registerLiveAgent-before-runPiTurn design depends on.
		// undefined preserves normal scheduling (the old boolean false).
		finishTurn: (turn, signal) => {
			if (turn.toolResults.some(result => questionLedger?.isAcknowledgment(result) || (kind === "practice" && isPluginProblemPoseAcknowledgment(result))) || stopper(turn))
				return { action: "end" };
			if (gradeState === "posed") return { action: "end" };
			const failedCheckpoint = opts.recall?.checkpoint && turn.message.content.some(part =>
				part.type === "toolCall" && part.name === "explain" && part.arguments.checkpoint &&
				turn.toolResults.some(r => r.toolCallId === part.id && r.isError));
			if (!signal?.aborted && (failedCheckpoint || (opts.recall?.requested && (turn.message.stopReason === "stop" || turn.toolResults.length)))) {
				if (++checkpointRefusals >= 3) throw new Error("The tutor couldn’t pose the checkpoint. Use Retry in the chat or reopen Session progress.");
				if (opts.recall?.requested) {
					recoverAfter = turn.message;
					return { action: "continue" };
				}
			}
			if (gradeState === "paused" || gradeState === "pausedDelivered") {
				// A note alongside a lookup cannot incorporate its result.
				// Keep the pause in force while the tutor finishes the summary.
				if (turn.toolResults.some(r => r.toolName !== "grade_recall" && r.toolName !== sendToUserTool.name && !isQuestion(r.toolName))) {
					for (const [i, part] of turn.message.content.entries()) {
						if (part.type === "text" && (turn.message !== gradedIn || i > gradeIndex))
							pausedNotes.add(part.text.trim());
					}
					gradeState = "paused";
				} else if (gradeState === "pausedDelivered" || hasFeedback(turn.message)) {
					return { action: "end" };
				}
			}
			// Bound recovery by unsuccessful generations, not individual calls.
			// A batch that eventually graded the answer starts a fresh feedback phase.
			const assessed = turn.toolResults.some(r => r.toolName === "grade_recall" && !r.isError);
			const refused = turn.toolResults.some(r => r.isError && (
				(gradeState === "pending" && r.toolName === "grade_recall") ||
				(gradeState === "paused" && r.toolName === sendToUserTool.name) ||
				(r.content[0]?.type === "text" && r.content[0].text === GRADE_TURN_BLOCK)));
			const incomplete = (gradeState === "pending" || gradeState === "paused") &&
				turn.message.stopReason === "stop" && !turn.toolResults.length;
			if (assessed) refusedTurns = 0;
			else if ((refused || incomplete) && ++refusedTurns >= 3)
				throw new Error("The tutor could not finish feedback. Use Retry if available or request another check.");
			if (incomplete && !signal?.aborted) {
				recoverAfter = turn.message;
				return { action: "continue" };
			}
			if (withheldFeedback && gradeState === "continue" && hasFeedback(turn.message)) withheldFeedback = false;
			// The learner asked for the reply again. An empty one would leave the lesson without a next step.
			if (opts.recall?.interrupted && !followUpAfter && !signal?.aborted && turn.message.stopReason === "stop" && !turn.toolResults.length) {
				followUpAfter = turn.message;
				return { action: "continue" };
			}
			// A successful grade is intermediate. Recover one premature prose stop
			// in this run only, never a historical grade or a deliberate ending.
			if (!gradedLesson || followUpAfter || signal?.aborted || turn.message.stopReason !== "stop" || turn.toolResults.length ||
				!turn.message.content.some(b => b.type === "text" && b.text.trim())) return;
			if (turn.newMessages.some(m => m.role === "toolResult" && m.toolName === "grade_recall" && !m.isError &&
				!(m.details as { pause?: boolean } | undefined)?.pause)) {
				followUpAfter = turn.message;
				return { action: "continue" };
			}
		},
		// Wave C (2026-09-26, owner correction same day): markers handed to a
		// live run drain from pi's STEERING queue — the lesson loop is one
		// continuous teach→quiz→teach run, so delivery must inject at turn
		// boundaries INSIDE the run, not wait for it to stop (follow-ups).
		// "all" joins every handed marker at one boundary, matching the idle
		// wake's carry-everything semantics (the default "one-at-a-time"
		// would spend one teacher turn per marker).
		steeringMode: "all",
		// Wave B (owner-approved 2026-09-26): the model-facing conversion is
		// THE app seam — markers flatten to their canonical user text
		// (HANDOFF_TEXT / steer text, all single-sourced),
		// UI-only markers (plan-block) drop, the app's id fields strip, and
		// an abort's dangling question call gets its INTERRUPTED result. It
		// must never throw (pi's convertToLlm contract).
		convertToLlm: course ? messages => courseMessages(messages, course.reference) : (messages) => {
			const projected = toLlmMessages(messages, opts.notebookImage
				? { image: opts.notebookImage, vision: engine.model.input.includes("image") }
				: undefined);
			// Model-only reminder. A queued steer takes precedence over recovery.
			if (recoverAfter && messages.at(-1) === recoverAfter) projected.push({
				role: "system", timestamp: recoverAfter.timestamp,
				content: opts.recall?.requested ? "Use the explain tool now with the scheduled checkpoint and node. No hints." : gradeState === "paused"
					? "The answer is graded. Give the requested closing feedback now. Do not repeat a lookup note or ask another question."
					: "The last written answer still needs a grade. Call grade_recall now. Do not repeat feedback.",
			});
			if (followUpAfter && messages.at(-1) === followUpAfter) projected.push({
				role: "system", timestamp: followUpAfter.timestamp,
				content: "Feedback was already delivered. Call the appropriate question tool now for the next exercise. Do not repeat feedback or grade again. Respect a requested pause or completed lesson.",
			});
			return projected;
		},
		...(opts.contextUpdates ? { prepareNextTurnWithContext: ({ context }: { context: { messages: AgentMessage[] } }) => {
			const messages = opts.contextUpdates!(context.messages);
			return messages.length ? { messages } : undefined;
		} } : {}),
		prepareRequest: (request) => {
			if (opts.callPurpose) {
				let learner = false, automatic = false;
				const messages = request.context.messages;
				for (const message of messages) {
					const id = (message as { id?: string }).id;
					const cause = nativeInputCause(message, messages.slice(0, messages.indexOf(message)));
					if (cause === "neutral") continue;
					if (id && seenInputs.has(id)) continue;
					if (id) seenInputs.add(id);
					if (cause === "learner" && id) learner = true;
					else automatic = true; // missing/unrecognized identity never grants foreground
				}
				if (automatic) opts.callPurpose.background = true;
				else if (learner) opts.callPurpose.background = false;
			}
			opts.requestCycle?.prepare(request);
			try { opts.validateContext?.(request.context.messages); }
			catch (error) {
				opts.requestCycle?.rejectLocalRequest();
				throw error;
			}
		},
	}, {
		chatId: opts.chatId, onUsage: opts.onUsage, runAcp: opts.runAcp, ...opts.acpResume,
		// Main tutoring/practice turns must actually reply or call a LearnHarness
		// tool. Background and worker adapters have independent completion rules.
		requireVisibleReply: nativeAcp && !!opts.chatId,
		onPromptDispatched: opts.onNativePromptDispatched,
		...(questionLedger ? {
			annotatedQuestionToolNames: questionLedger.tools.map(tool => tool.name),
			attestAnnotatedQuestionAck: (assistant, call, result) => questionLedger.attestNativeAck(assistant, call, result),
		} : {}),
		normalizeAssistant: (message) => normalizeEmptyLengthResponse(message, engine.model),
	});
	questionLedger?.bind(agent);
	// ACP reports aggregate prompt usage after streamed tool-call snapshots
	// have settled; its dedicated callback, not each snapshot, owns billing.
	if (opts.onUsage && !nativeAcp) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				// A cancelled call is not a billed step (partial/estimated
				// usage on an aborted message is not money spent).
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

/**
 * The PROBER (agent A): the quizzing tool (quiz, or explain under free
 * recall — no nodeId either way) + ask + probe_done, lean on
 * probing doctrine. Its whole job is bracketing the learner's edge and
 * concluding with the assessment (probe_done) — which also queues the
 * handoff wake (see tools/probe.ts) and is the transcript seam the
 * handler keys teacher construction on.
 */
export function createProberAgent(ctx: ProberToolContext, opts: AgentBuildOptions = {}) {
	return baseAgentOptions("prober", opts, Object.values(createProberTools({ ...ctx, filing: opts.filing }, opts.toolToggles)));
}

export function createCourseAgent(kind: "teacher" | "prober", ctx: ProbeDoneContext, turn: CourseTurn, opts: AgentBuildOptions) {
	const engine = opts.engine;
	if (!engine?.streamFn || [engine.model.provider, turn.reader.model.provider].includes(ANTIGRAVITY_PROVIDER))
		throw new Error("Paper lessons require a verifiable provider stream.");
	const free = quizMechanics(opts.toolToggles) === "free";
	const context = { ...ctx, coursePlan: { paperIds: (): string[] => course.citedPaperIds() } };
	const check = kind === "teacher"
		? free ? teachExplainToolFor(context) : teachQuizToolFor(context)
		: free ? probeExplainTool : probeQuizTool;
	const tools = healToolRecord({
		[check.name]: check,
		...(opts.recall?.due ? { explain: teachExplainToolFor(context, opts.recall.due) } : {}),
		...(opts.recall?.answer ? { grade_recall: gradeRecall(opts.recall.answer) } : {}),
		ask_user_question: askUserQuestionTool,
		...(kind === "teacher" ? planTools(context) : probeDoneTool(ctx)),
	});
	const course = courseTeaching(kind, turn, opts.messages ?? [], new Set(Object.keys(tools)), engine.streamFn, opts.onUsage);
	return baseAgentOptions(kind, { ...opts, tools, contextUpdates: undefined }, Object.values(tools), undefined, undefined, course);
}

/**
 * The TEACHER (agent B): enters at planning (the probe is already
 * concluded — its assessment is in the transcript), owns plan_init and the
 * full toolset (teach questions with validated nodeId, the map, research,
 * demos).
 */
export function createTeacherAgent(
	// Optional so tests can construct a bare mock-driven agent (no storage
	// wiring): without ctx the tools fall back to the validation-free
	// question set. The handler ALWAYS passes ctx (the composition root).
	ctx?: TeacherToolContext,
	opts: AgentBuildOptions = {},
) {
	const tools = opts.tools ?? (ctx ? createTeacherTools(ctx, opts.toolToggles) : bareQuestionTools());
	if (!opts.tools && ctx && (opts.recall?.due || opts.recall?.checkpoint))
		tools.explain = withArgumentHeal(teachExplainToolFor(ctx, opts.recall.due, opts.recall.checkpoint));
	// The question put aside may come from the other answer mode.
	const back = opts.recall?.setAside?.tool;
	if (!opts.tools && ctx && back === "explain") tools.explain ??= withArgumentHeal(teachExplainToolFor(ctx));
	if (!opts.tools && ctx && back === "quiz") tools.quiz ??= withArgumentHeal(teachQuizToolFor(ctx));
	if (!opts.tools && opts.recall?.answer) tools.grade_recall = gradeRecall(opts.recall.answer, opts.recall.opening, opts.recall.struggling);
	return baseAgentOptions("teacher", opts, Object.values(tools), ctx
		? nodeId => ctx.chatStore.getChat(ctx.chatId)?.tree?.nodes.some(node => node.id === nodeId) ?? false
		: undefined);
}

/** The bare teach question set (tests, bare agents): quiz with the shared
 *  authoring refinement (quizInputProblems, run in execute — returns an
 *  invalidInputResult isError result the model retries on, pi 1.0
 *  convention) but NO per-session nodeId check (no record to read),
 *  plus ask. */
export function bareQuestionTools(): Record<string, AgentTool<any>> {
	// A typed const (not an inline literal): the specific AgentTool typing
	// gives execute its precise Static input; heterogeneous records take
	// AgentTool<any>, whose loose Static would smudge it to unknown.
	const quiz: AgentTool<typeof quizInputObject> = {
		name: "quiz",
		label: "quiz",
		description: "Ask the learner a graded question.",
		parameters: quizInputObject,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const problems = quizInputProblems(input);
			if (problems.length > 0) return invalidInputResult("quiz", problems);
			return questionResult();
		},
	};
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the bare quiz carried NO prepareArguments at all — not even the
	// options-unwrap; now it gets the full standard heal like every tool.
	return healToolRecord({
		quiz,
		ask_user_question: askUserQuestionTool,
	});
}

/**
 * The PRACTITIONER (practice sessions, owner design 2026-10-04): built
 * from turn 1 of a kind:"practice" session — no prober→teacher split,
 * no plan tools, no question tools. Its registry is problem + conclude
 * alongside file, image-display, research/PDF and gated graph-reader tools
 * (tools/practice.ts); the doctrine prompt (prompts/practice/) carries the
 * method. A successful problem pose ends
 * the run, natively for a problem-only batch and via the shared stop hook
 * for a mixed batch (including caller-injected legacy output tools).
 * Practice uses ordinary final prose, not the explicit output tool.
 */
export function createPracticeAgent(ctx: PracticeToolContext, opts: AgentBuildOptions = {}) {
	// Explicit test registries bypass all builtin construction and contributions.
	if (opts.tools !== undefined) return baseAgentOptions("practice", opts, Object.values(opts.tools));
	const gate = createPracticeGate(ctx);
	if (gate.review || gate.goal) {
		// Keep the native problem format and scoring gate. Only goals with
		// attached material need the same read-only tools as regular practice.
		const { problem, conclude, read, ls, find, grep, pdf } = practiceTools(ctx, gate);
		const allowed = [problem!, conclude!];
		if (gate.goal && !gate.review && opts.lessonSources?.length) {
			allowed.push(read!, ls!, find!, grep!);
			if (pdf) allowed.push(pdf);
		}
		return baseAgentOptions("practice", { ...opts, pluginContributions: undefined, sessionMemory: undefined },
			allowed, undefined, { gate, graphNodes: ctx.graphNodes });
	}
	return baseAgentOptions("practice", opts, Object.values(practiceTools({ ...ctx, filing: opts.filing }, gate)), undefined, { gate, graphNodes: ctx.graphNodes });
}

export type ProberAgent = ReturnType<typeof createProberAgent>;
export type TeacherAgent = ReturnType<typeof createTeacherAgent>;
export type PracticeAgent = ReturnType<typeof createPracticeAgent>;
export type TeachingAgent = ProberAgent | TeacherAgent | PracticeAgent;
