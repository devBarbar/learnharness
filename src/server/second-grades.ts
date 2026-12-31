/**
 * Runs the second grading (subagents/second-grader.ts) after a lesson turn and
 * once after boot. Nothing waits for it, the tutor never sees its scores and a
 * failure only leaves an answer for later.
 */
import type { PiEngine } from "../agent/models.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { callUsage } from "../agent/subagents/extraction.ts";
import { gradeAgain } from "../agent/subagents/second-grader.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { ROLE_SLOT } from "../core/settings.ts";
import { secondRubric, type GradingCall, type SecondGrade, type SecondGrades } from "../core/learning-proof.ts";
import { notebookAttachmentsOf } from "../core/native-messages.ts";
import { lessonChecks } from "../core/retention.ts";
import { projectSessionEvidence } from "../core/session-evidence.ts";
import { comparable } from "../core/session-progress.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { globalCache } from "../store/fs-cache.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { providerKeyPresent } from "./keys.ts";
import { stores } from "./stores.ts";

const hour = 3_600_000;
const mostTries = 5;
/** 1, 4, 16 and 64 hours, so a provider that is out for a few days doesn't use up every try. */
const pauseAfter = (tries: number) => hour * 4 ** (tries - 1);

/** Written checks the proof can use that have no score by the current rule yet. One that failed is due after a pause. */
export function answersToGrade(record: ChatRecord, grades: SecondGrades) {
	if (record.kind === "practice" || record.course) return [];
	const chat = { ...record, messages: projectNativePoseMessages(record) };
	const events = projectSessionEvidence(chat)?.events ?? [];
	return lessonChecks(chat, events, true).flatMap(check => {
		if ((!check.checkpoint && !check.task) || !comparable(check)) return [];
		const last = grades[check.answerId], saved = last?.rubric === secondRubric ? last : undefined;
		if (saved && (saved.score !== undefined || saved.tries >= mostTries)) return [];
		const answer = events.find(e => e.kind === "answer" && e.messageId === check.answerId);
		const question = events.find(e => e.kind === "question" && e.messageIndex === answer?.pose?.messageIndex && e.partIndex === answer.pose.partIndex);
		if (!answer || !question?.text) return [];
		const message = chat.messages.find(m => m.id === check.answerId)!;
		return [{
			answerId: check.answerId, dontKnow: answer.dontKnow === true, tries: saved?.tries ?? 0, due: saved ? saved.at + pauseAfter(saved.tries) : 0,
			question: question.text, context: question.context, solution: answer.revealText ?? "",
			answer: [["", answer.text], ["Reasoning:\n", answer.thinking], ["Notes made while reading the task:\n", answer.readingThinking]]
				.flatMap(([label, text]) => text?.trim() ? [label + text] : []).join("\n\n"),
			pages: notebookAttachmentsOf(message),
			pictures: Array.isArray(message.content) ? message.content.flatMap(part => part.type === "image" ? [part] : []) : [],
		}];
	});
}

/** The model for this answer, or nothing while background work isn't possible or allowed. */
function engineFor(pictures: boolean): PiEngine | undefined {
	const settings = stores.settingsStore.readSettings();
	for (const role of ["auditor", "pdfReader"] as const) {
		const spec = resolveRoleSpec(role, settings);
		if (!spec || !connectionBackgroundAllowed(spec.provider) || !providerKeyPresent(spec.provider)) continue;
		try {
			const engine = piEngineForSpec(spec, true, undefined, () => stores.settingsStore.readSettings()?.models?.[ROLE_SLOT[role]]?.cacheRetention);
			if (!pictures || engine.model.input.includes("image")) return engine;
		} catch (error) { console.warn(`[second grading] ${spec.provider} can’t be used:`, (error as Error).message); }
	}
}

/** Lessons being graded right now. */
const active = () => globalCache("second-grading-active", () => new Map<string, AbortController>());
/** Ends the model call for a lesson that was deleted. */
export const stopSecondGrading = (chatId: string) => active().get(chatId)?.abort();

/** Grades what is due in one lesson. "later" when an answer still has to wait, "stop" when no model can be reached. */
export async function gradeLessonAgain(chatId: string, options: { engine?: typeof engineFor; grade?: typeof gradeAgain; now?: () => number } = {}) {
	const stop = new AbortController();
	active().set(chatId, stop);
	try { return await gradeLesson(chatId, stop.signal, options); }
	finally { active().delete(chatId); }
}

async function gradeLesson(chatId: string, deleted: AbortSignal, { engine = engineFor, grade = gradeAgain, now = Date.now }: NonNullable<Parameters<typeof gradeLessonAgain>[1]>): Promise<"done" | "later" | "stop"> {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return "done";
	let failures = 0, outcome: "done" | "later" = "done";
	for (const { answerId, dontKnow, tries, due, pages, pictures, ...answer } of answersToGrade(record, stores.learningStore.readSecond())) {
		if (due > now()) { outcome = "later"; continue; }
		const save = (result: Pick<SecondGrade, "model" | "tries" | "score" | "calls">) => {
			// Read again: the file may have changed while the model was busy.
			const grades = stores.learningStore.readSecond(), before = grades[answerId];
			const calls = [...before?.calls ?? [], ...result.calls ?? []];
			stores.learningStore.writeSecond({ ...grades, [answerId]: { ...result, at: now(), rubric: secondRubric, chat: chatId, ...(calls.length && { calls }) } });
		};
		if (dontKnow) { save({ model: "none", tries: 0, score: 0 }); continue; }
		const written = pages.map(page => ({ page, bytes: stores.notebookStore.readImage(chatId, page.file) }))
			.flatMap(({ page, bytes }) => bytes?.length ? [{ type: "image" as const, data: bytes.toString("base64"), mimeType: page.mimeType }] : []);
		const images = [...written, ...pictures];
		// Half an answer would only get half a score.
		if (written.length < pages.length || !answer.solution || (!answer.answer && !images.length)) { save({ model: "none", tries: mostTries }); continue; }
		const chosen = engine(images.length > 0);
		if (!chosen) {
			// Without a model that reads pictures, typed answers can still be graded.
			if (!images.length || !engine(false)) return "stop";
			outcome = "later";
			continue;
		}
		const model = `${chosen.model.provider}:${chosen.model.id}`, calls: GradingCall[] = [];
		// Counted before the call, so a full disk or a restart can't repeat it without end.
		save({ model, tries: tries + 1 });
		let score: number | null;
		try {
			score = await grade({ ...answer, images }, { engine: chosen, signal: AbortSignal.any([deleted, AbortSignal.timeout(180_000)]), onUsage: usage => calls.push({ ...callUsage(usage), at: now(), model }) });
		} catch (error) {
			if (deleted.aborted) return "done";
			console.warn(`[second grading] ${answerId} failed:`, (error as Error).message);
			save({ model, tries: tries + 1, calls });
			outcome = "later";
			// One answer can be the problem. Two in a row mean the provider is.
			if (++failures === 2) return "stop";
			continue;
		}
		if (deleted.aborted) return "done";
		save(score === null ? { model, tries: mostTries, calls } : { model, tries: tries + 1, score, calls });
		failures = 0;
	}
	return outcome;
}

/** Lessons whose answers wait for the second grading, one lesson after the other. What is left comes up again an hour later. */
export function gradingQueue(grade: (chatId: string) => ReturnType<typeof gradeLessonAgain> = id => gradeLessonAgain(id),
	inAnHour: (run: () => void) => void = run => { setTimeout(run, hour).unref(); }) {
	const waiting = new Set<string>();
	let running = false, scheduled = false;
	const run = async () => {
		if (running) return;
		running = true;
		const later: string[] = [];
		// A lesson that is added again while it is being graded gets another turn.
		for (const id of waiting) {
			waiting.delete(id);
			const outcome = await grade(id).catch(error => {
				console.error("[second grading] Stopped:", error);
				return "stop" as const;
			});
			if (outcome !== "done") later.push(id);
			if (outcome === "stop") break;
		}
		for (const id of later) waiting.add(id);
		running = false;
		if (!waiting.size || scheduled) return;
		scheduled = true;
		inAnHour(() => { scheduled = false; void run(); });
	};
	return (ids: string[]) => { for (const id of ids) waiting.add(id); return run(); };
}

/** Start the second grading for a lesson. Without an id: for all of them. */
export function startSecondGrading(chatId?: string) {
	if (process.env.NODE_ENV === "test") return;
	try { void globalCache("second-grading", () => gradingQueue())(chatId ? [chatId] : stores.chatStore.listChats().map(chat => chat.id)); }
	catch (error) { console.error("[second grading] Could not list the lessons:", error); }
}
