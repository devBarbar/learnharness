import { nextSteps, targetSortKey, type ActiveLesson, type MixedPracticeOffer } from "../core/next-step.ts";
import { lessonChecks, type Check } from "../core/retention.ts";
import { activeProblemOf, pluginQuestionCallsOf, questionCallsOf } from "../core/native-messages.ts";
import { failedResponseAtEnd, unansweredInput } from "../core/input-events.ts";
import { checkLabel, checkpointRequest, isReview, nextCheckpoint, returningTopic, returnRequest, type SessionProgress } from "../core/session-progress.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { resumedQuestion } from "../core/set-aside.ts";
import { mixedPracticeAttempt, reviewDay, type MixedPracticeAttempt } from "../core/spaced-reasoning.ts";
import { MIXED_PRACTICE_PROMPT, pickLessonMix, type StudyReport } from "../core/study.ts";
import { placementOf } from "../core/source-organization.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { handleChatInput } from "./chat-handler.ts";
import { compactionInFlight } from "./compaction.ts";
import { reasoningLibrary, startReasoning } from "./spaced-reasoning.ts";
import { sourceDirectory } from "./source-organization.ts";
import { studyMixedContext, studySelection } from "./study.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

const host = globalThis as typeof globalThis & { __lhNextStarts?: Set<string> };
const starting = host.__lhNextStarts ??= new Set<string>();

const MIXED_COOLDOWN_MS = 2 * 86_400_000;

export interface NextPracticeContext {
	concepts: StudyReport["concepts"];
	timeline?: StudyReport["timeline"];
	mixed: MixedPracticeAttempt[];
	practiceTouches: ReadonlyMap<string, number>;
}

const attemptEndedAt = (a: MixedPracticeAttempt) =>
	a.concludedAt !== undefined || a.dismissedAt !== undefined
		? Math.max(a.concludedAt ?? 0, a.dismissedAt ?? 0) : undefined;

function selectMixedPractice(
	sessions: SessionProgress[],
	titles: Record<string, string>,
	context: NextPracticeContext | undefined,
	now: number,
	today: number,
): { offer?: MixedPracticeOffer; practisedToday: boolean; concludedToday: boolean; eligibleIds: Set<string> } {
	const eligibleIds = new Set<string>();
	if (!context) return { practisedToday: false, concludedToday: false, eligibleIds };
	const { concepts, mixed, practiceTouches } = context;
	const activeById = new Map(sessions.filter(s => !s.paused).map(s => [s.id, s]));
	const conceptsByLesson = new Map<string, StudyReport["concepts"]>();
	for (const c of concepts) {
		for (const source of c.sources) {
			if (!activeById.has(source)) continue;
			let list = conceptsByLesson.get(source);
			if (!list) { list = []; conceptsByLesson.set(source, list); }
			list.push(c);
		}
	}
	let practisedToday = false;
	let concludedToday = false;
	const resumableByLesson = new Map<string, MixedPracticeAttempt>();
	const latestMixedByLesson = new Map<string, number>();
	for (const attempt of mixed) {
		const endedAt = attemptEndedAt(attempt);
		if (attempt.concludedAt !== undefined) {
			latestMixedByLesson.set(attempt.lessonId, Math.max(latestMixedByLesson.get(attempt.lessonId) ?? 0, attempt.concludedAt));
			if (attempt.concludedAt >= today) concludedToday = true;
		}
		if (endedAt !== undefined) {
			if (endedAt >= today) practisedToday = true;
		} else if (attempt.startedAt >= today) {
			const prev = resumableByLesson.get(attempt.lessonId);
			if (!prev || attempt.startedAt > prev.startedAt) resumableByLesson.set(attempt.lessonId, attempt);
		}
	}
	const seenToday = new Set((context.timeline ?? []).filter(h => h.at >= today && h.mode === "reentry").flatMap(h => h.concepts));
	const target = targetSortKey;
	const candidates: { id: string; title: string; concepts: number; resume: boolean; session: SessionProgress; lastPractised: number; maxPriority: number }[] = [];
	for (const [id, session] of activeById) {
		const lessonConcepts = conceptsByLesson.get(id) ?? [];
		const resumable = resumableByLesson.get(id);
		const lastPractised = Math.max(
			latestMixedByLesson.get(id) ?? 0,
			...lessonConcepts.map(c => practiceTouches.get(c.id) ?? 0),
		);
		const maxPriority = lessonConcepts.reduce((m, c) => Math.max(m, c.priority), 0);
		if (resumable) {
			eligibleIds.add(id);
			candidates.push({
				id, title: titles[id] ?? session.title, concepts: Math.max(pickLessonMix(lessonConcepts, id, seenToday).length, 2),
				resume: true, session, lastPractised, maxPriority,
			});
		} else if (lessonConcepts.length >= 2 && (lastPractised === 0 || now - lastPractised >= MIXED_COOLDOWN_MS)) {
			eligibleIds.add(id);
			candidates.push({
				id, title: titles[id] ?? session.title, concepts: pickLessonMix(lessonConcepts, id, seenToday).length,
				resume: false, session, lastPractised, maxPriority,
			});
		}
	}
	candidates.sort((a, b) =>
		(b.resume ? 1 : 0) - (a.resume ? 1 : 0)
		|| target(a.session).localeCompare(target(b.session))
		|| a.lastPractised - b.lastPractised
		|| b.maxPriority - a.maxPriority
		|| a.id.localeCompare(b.id));
	const top = candidates[0];
	return {
		practisedToday,
		concludedToday,
		eligibleIds,
		offer: top && { id: top.id, title: top.title, concepts: top.concepts, ...(top.resume && { resume: true }) },
	};
}

/** What to do now, for every app. `cards` counts due cards, `carded` tells
 * whether some were already reviewed today. */
export function nextReport(
	sessions: SessionProgress[],
	checks: Check[],
	titles: Record<string, string>,
	cards = 0,
	carded = false,
	practiceContext?: NextPracticeContext,
) {
	const now = Date.now(), today = reviewDay(now);
	let library: ReturnType<typeof reasoningLibrary> | undefined;
	try { library = reasoningLibrary(); }
	catch (error) { console.error("Spaced reasoning unavailable", error); }
	const reviews = library?.attempts.filter(a => a.result && a.result.outcome !== "skipped" && a.result.at >= today).length ?? 0;
	const tests = checks.filter(c => !c.skipped && !c.needsGrade && c.at >= today && isReview(c, checks)).length;
	const chats = library?.chats ?? stores.chatStore.listChats();
	const activeSessions = sessions.filter(s => !s.paused);
	const studied = new Map(activeSessions.map(s => [s.id, s.studied]));
	const lessons: ActiveLesson[] = chats
		.filter(c => c.kind !== "practice" && !c.course && !c.paused && studied.has(c.id))
		.map(c => ({
			id: c.id,
			title: titles[c.id] ?? c.title,
			waiting: !!c.pendingQuestion,
			studied: studied.get(c.id)!,
			createdAt: Date.parse(c.createdAt) || 0,
		}));
	const { offer: practice, practisedToday, concludedToday } = selectMixedPractice(sessions, titles, practiceContext, now, today);
	return nextSteps({
		sessions, review: library?.status, reviewed: reviews > 0,
		practice, practised: practisedToday,
		cards, carded, done: reviews + tests + (concludedToday ? 1 : 0),
		lessons, now,
	});
}

function findTodayMixedPractice(lessonId: string, today: number): { id: string; messagesLength: number; hasActiveProblem: boolean } | undefined {
	let best: { id: string; startedAt: number; messagesLength: number; hasActiveProblem: boolean } | undefined;
	stores.chatStore.listChats(record => {
		if (record.kind !== "practice") return record.messages;
		const projected = projectNativePoseMessages(record);
		const attempt = mixedPracticeAttempt(record.id, projected, record.sideChats);
		if (attempt && attempt.lessonId === lessonId && attempt.startedAt >= today && attemptEndedAt(attempt) === undefined) {
			if (!best || attempt.startedAt > best.startedAt) {
				best = { id: record.id, startedAt: attempt.startedAt, messagesLength: projected.length, hasActiveProblem: !!activeProblemOf(projected) };
			}
		}
		return projected;
	});
	return best;
}

async function startMixedPractice(lessonId: string, run: typeof handleChatInput): Promise<{ id: string } | { error: string; status: number }> {
	let lockKey: string | undefined;
	let createdId: string | undefined;
	try {
		const chat = stores.chatStore.getChat(lessonId);
		if (!chat || chat.kind === "practice" || chat.course) return { error: "Lesson not found.", status: 404 };
		if (chat.paused) return { error: "This lesson is paused. Resume it first.", status: 409 };
		const now = Date.now(), today = reviewDay(now);
		const key = "practice";
		const ctx = studyMixedContext();
		const { practisedToday, eligibleIds } = selectMixedPractice(ctx.sessions, ctx.titles, ctx, now, today);
		if (practisedToday) {
			return { error: "Mixed practice changed in the meantime. Refresh and try again.", status: 409 };
		}
		const existing = findTodayMixedPractice(chat.id, today);
		if (existing) {
			if (isTurnRunning(existing.id) || starting.has(key) || existing.hasActiveProblem || existing.messagesLength > 1) {
				return { id: existing.id };
			}
			const strong = stores.settingsStore.readSettings()?.models?.strong;
			if (!strong?.model) return { error: "Set up your tutor model on the desktop first.", status: 503 };
			const record = stores.chatStore.getChat(existing.id);
			if (record) stores.chatStore.saveSettings(existing.id, {
				...record.settings,
				model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
			});
			lockKey = key;
			starting.add(lockKey);
			const response = await run(existing.id, { type: "text", text: MIXED_PRACTICE_PROMPT });
			if (!response.ok && !isTurnRunning(existing.id))
				return { error: "Couldn’t start mixed practice. Check the tutor and model on the desktop, then try again.", status: response.status };
			await response.body?.cancel().catch(() => {});
			return { id: existing.id };
		}
		if (starting.has(key)) return { error: "Mixed practice is already opening.", status: 409 };
		if (!eligibleIds.has(chat.id)) {
			return { error: "Mixed practice changed in the meantime. Refresh and try again.", status: 409 };
		}
		const seenToday = new Set(ctx.timeline.filter(h => h.at >= today && h.mode === "reentry").flatMap(h => h.concepts));
		const pickedIds = pickLessonMix(ctx.concepts, chat.id, seenToday);
		if (pickedIds.length < 2) return { error: "Mixed practice needs at least two saved ideas from this lesson.", status: 409 };
		const marker = studySelection(pickedIds, true);
		if (!marker) return { error: "Mixed practice is unavailable right now. Refresh and try again.", status: 409 };
		marker.details = { ...(marker.details as Record<string, unknown>), mixedPractice: { lessonId: chat.id } };
		const strong = stores.settingsStore.readSettings()?.models?.strong;
		if (!strong?.model) return { error: "Set up your tutor model on the desktop first.", status: 503 };
		lockKey = key;
		starting.add(lockKey);
		const created = stores.chatStore.createChat(`Mixed practice · ${chat.title}`, "practice");
		createdId = created.id;
		try {
			stores.chatStore.saveSettings(created.id, {
				model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
			});
			stores.chatStore.saveMessages(created.id, [marker]);
		} catch (error) {
			if (stores.chatStore.getChat(created.id)?.messages.length === 0) stores.chatStore.deleteChat(created.id);
			throw error;
		}
		const response = await run(created.id, { type: "text", text: MIXED_PRACTICE_PROMPT });
		if (!response.ok && !isTurnRunning(created.id)) {
			const saved = stores.chatStore.getChat(created.id);
			if (saved?.messages.length === 1 && saved.messages[0]?.id === marker.id) {
				stores.chatStore.deleteChat(created.id);
			}
			return { error: "Couldn’t start mixed practice. Check the tutor and model on the desktop, then try again.", status: response.status };
		}
		try {
			const folderId = placementOf(stores.sourceOrganizationStore.read(), chat.id)?.folderId ?? null;
			if (folderId) sourceDirectory.change({ action: "move", kind: "source", id: created.id, parentId: folderId });
		} catch { /* Folder filing is best-effort; never block starting practice. */ }
		await response.body?.cancel().catch(() => {});
		return { id: created.id };
	} catch (error) {
		console.error("Could not start mixed practice", error);
		if (createdId) {
			const saved = stores.chatStore.getChat(createdId);
			if (saved && saved.messages.length <= 1) stores.chatStore.deleteChat(createdId);
		}
		return { error: "Couldn’t start mixed practice. Check the desktop storage and try again.", status: 500 };
	} finally {
		if (lockKey) starting.delete(lockKey);
	}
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
	if (kind === "practice") {
		if (typeof id !== "string" || !id) return { error: "Lesson not found.", status: 404 };
		return startMixedPractice(id, run);
	}
	const chat = typeof id === "string" ? stores.chatStore.getChat(id) : null;
	if (!chat || chat.kind === "practice" || (kind !== "check" && kind !== "return")) return { error: "Lesson not found.", status: 404 };
	if (chat.paused) return { error: "This lesson is paused. Resume it first.", status: 409 };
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
