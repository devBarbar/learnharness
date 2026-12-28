import { nextSteps } from "../core/next-step.ts";
import { lessonChecks, type Check } from "../core/retention.ts";
import { activeProblemOf, pluginQuestionCallsOf, questionCallsOf } from "../core/native-messages.ts";
import { failedResponseAtEnd, unansweredInput } from "../core/input-events.ts";
import { checkLabel, checkpointRequest, isReview, nextCheckpoint, returningTopic, returnRequest, type SessionProgress } from "../core/session-progress.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { resumedQuestion } from "../core/set-aside.ts";
import { reviewDay } from "../core/spaced-reasoning.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { handleChatInput } from "./chat-handler.ts";
import { compactionInFlight } from "./compaction.ts";
import { reasoningLibrary, startReasoning } from "./spaced-reasoning.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

const host = globalThis as typeof globalThis & { __lhNextStarts?: Set<string> };
const starting = host.__lhNextStarts ??= new Set<string>();

/** What to do now, for every app. `cards` counts due cards, `carded` tells
 * whether some were already reviewed today. */
export function nextReport(sessions: SessionProgress[], checks: Check[], titles: Record<string, string>, cards = 0, carded = false) {
	const now = Date.now(), today = reviewDay(now);
	let library: ReturnType<typeof reasoningLibrary> | undefined;
	try { library = reasoningLibrary(); }
	catch (error) { console.error("Spaced reasoning unavailable", error); }
	const reviews = library?.attempts.filter(a => a.submitted && (a.result?.at ?? a.started) >= today).length ?? 0;
	const tests = checks.filter(c => !c.skipped && c.at >= today && isReview(c, checks)).length;
	const chats = library?.chats ?? stores.chatStore.listChats();
	// A check in an older lesson doesn't make it the one to continue.
	const studied = new Map(sessions.map(s => [s.id, s.studied]));
	const last = chats.filter(c => c.kind !== "practice" && !c.course && studied.has(c.id))
		.sort((a, b) => studied.get(b.id)! - studied.get(a.id)!)[0];
	return nextSteps({ sessions, review: library?.status, reviewed: reviews > 0, cards, carded, done: reviews + tests,
		last: last && { id: last.id, title: titles[last.id] ?? last.title, waiting: !!last.pendingQuestion }, now });
}

/** One tap from any app. Opens the lesson, and poses the check that is due
 * unless something in it needs the learner first. `label`, `title` and
 * `question` are what the learner saw. If another device moved the lesson on,
 * nothing happens: a draft must never reach another question. */
export async function startNext(request: Record<string, unknown>, run = handleChatInput): Promise<{ id: string } | { error: string; status: number }> {
	const { kind, id, title, label, draft } = request;
	if (kind === "review") {
		let token: string | undefined;
		try { token = reasoningLibrary().status.token; }
		catch (error) {
			console.error("Spaced reasoning unavailable", error);
			return { error: "Reviews are unavailable right now. Your lessons are fine.", status: 503 };
		}
		const result = await startReasoning(token, run);
		return result.id ? { id: result.id } : { error: result.error ?? "No review is due.", status: result.status ?? 409 };
	}
	const chat = typeof id === "string" ? stores.chatStore.getChat(id) : null;
	if (!chat || chat.kind === "practice" || (kind !== "check" && kind !== "return")) return { error: "Lesson not found.", status: 404 };
	if (draft !== undefined && (typeof draft !== "string" || draft.length > 32_000)) return { error: "This draft is too long to keep. Shorten it first.", status: 400 };
	if (isTurnRunning(chat.id) || starting.has(chat.id)) return { id: chat.id };
	if (compactionInFlight(chat.id)) return { error: "Wait for the lesson summary to finish, then try again.", status: 409 };
	const open = questionCallsOf(chat.messages).filter(call => call.status === "answerable");
	// The tutor asked two questions at once, and only the first is answered. It has no feedback yet.
	const half = !!open[0] && chat.messages.slice(chat.messages.findIndex(m => m.id === open[0]!.messageId)).some(m => m.role === "toolResult" &&
		(QUESTION_TOOLS as readonly string[]).includes(m.toolName) && !(m.details as { dismissed?: boolean } | undefined)?.dismissed);
	// Feedback still to come, a second question or a plugin's own question can't
	// be set aside safely. An open check is what the learner asked for.
	if (failedResponseAtEnd(chat.messages) || unansweredInput(chat.messages) || projectNativePoseMessages(chat) !== chat.messages || activeProblemOf(chat.messages) ||
		pluginQuestionCallsOf(chat.messages).some(c => c.status === "answerable" || c.status === "unreadable") ||
		half || open.length > 1 || (open[0]?.input as { checkpoint?: unknown } | undefined)?.checkpoint) return { id: chat.id };
	const now = Date.now(), checks = lessonChecks(chat);
	const due = kind === "return" ? returningTopic(chat, checks, now) : nextCheckpoint(chat, checks, now);
	const question = open[0] && (resumedQuestion(chat.messages)?.toolCallId ?? open[0].toolCallId);
	const moved = ("question" in request || draft) && (request.question ?? undefined) !== question;
	if (!due || due.due > now || moved || (title !== undefined && title !== due.title) || (label !== undefined && label !== checkLabel(due)))
		return { error: "This check changed in the meantime. Refresh and try again.", status: 409 };
	starting.add(chat.id);
	try {
		const response = await run(chat.id, { type: "text", text: kind === "return" ? returnRequest : checkpointRequest,
			...(open[0] && { setAside: { toolCallId: open[0].toolCallId, ...(draft ? { draft } : {}) } }) });
		if (!response.ok && !isTurnRunning(chat.id))
			return { error: "Couldn’t start the check. Look at the lesson and the tutor model on the desktop, then try again.", status: response.status };
		await response.body?.cancel().catch(() => {});
		return { id: chat.id };
	} finally {
		starting.delete(chat.id);
	}
}
