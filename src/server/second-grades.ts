/**
 * Runs the second grading (subagents/second-grader.ts) after a lesson turn and
 * once after boot. Nothing waits for it, the tutor never sees its scores and a
 * failure only leaves an answer for later.
 */
import type { PiEngine } from "../agent/models.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { callUsage } from "../agent/subagents/extraction.ts";
import { gradeAgain, secondRubric } from "../agent/subagents/second-grader.ts";
import type { CallUsage, ChatRecord } from "../core/contracts.ts";
import { ROLE_SLOT } from "../core/settings.ts";
import type { SecondGrade, SecondGrades } from "../core/learning-proof.ts";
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

/** Written checks the proof can use that have no score by the current rule yet. */
export function answersToGrade(record: ChatRecord, grades: SecondGrades, now: number) {
	if (record.kind === "practice" || record.course) return [];
	const chat = { ...record, messages: projectNativePoseMessages(record) };
	const events = projectSessionEvidence(chat)?.events ?? [];
	return lessonChecks(chat, events, true).flatMap(check => {
		if ((!check.checkpoint && !check.task) || !comparable(check)) return [];
		const saved = grades[check.answerId];
		if (saved?.rubric === secondRubric && (saved.score !== undefined || saved.tries >= mostTries || now - saved.at < hour)) return [];
		const answer = events.find(e => e.kind === "answer" && e.messageId === check.answerId);
		const question = events.find(e => e.kind === "question" && e.messageIndex === answer?.pose?.messageIndex && e.partIndex === answer.pose.partIndex);
		if (!answer || !question?.text) return [];
		const message = chat.messages.find(m => m.id === check.answerId)!;
		return [{
			answerId: check.answerId, dontKnow: answer.dontKnow === true, tries: saved?.rubric === secondRubric ? saved.tries : 0,
			question: question.text, context: question.context, solution: answer.revealText ?? "",
			answer: [answer.text, answer.thinking, answer.readingThinking].filter(text => text?.trim()).join("\n\n"),
			pages: notebookAttachmentsOf(message),
		}];
	});
}

/** The model for this answer, or nothing while background work isn't possible or allowed. */
function engineFor(pictures: boolean): PiEngine | undefined {
	const settings = stores.settingsStore.readSettings();
	for (const role of ["auditor", "pdfReader"] as const) {
		const spec = resolveRoleSpec(role, settings);
		if (!spec || !connectionBackgroundAllowed(spec.provider) || !providerKeyPresent(spec.provider)) continue;
		const engine = piEngineForSpec(spec, true, undefined, () => stores.settingsStore.readSettings()?.models?.[ROLE_SLOT[role]]?.cacheRetention);
		if (!pictures || engine.model.input.includes("image")) return engine;
	}
}

/** Grades what is due in one lesson. "later" when an answer failed, "stop" when no model can be reached. */
export async function gradeLessonAgain(chatId: string, { engine = engineFor, grade = gradeAgain, now = Date.now } = {}): Promise<"done" | "later" | "stop"> {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return "done";
	let failures = 0, outcome: "done" | "later" = "done";
	for (const { answerId, dontKnow, tries, pages, ...answer } of answersToGrade(record, stores.learningStore.readSecond(), now())) {
		const save = (result: Pick<SecondGrade, "model" | "tries" | "score" | "calls">) => {
			// Read again: the file may have changed while the model was busy.
			const grades = stores.learningStore.readSecond(), before = grades[answerId];
			const calls = [...before?.calls ?? [], ...result.calls ?? []];
			stores.learningStore.writeSecond({ ...grades, [answerId]: { ...result, at: now(), rubric: secondRubric, chat: chatId, ...(calls.length && { calls }) } });
		};
		if (dontKnow) { save({ model: "none", tries: 0, score: 0 }); continue; }
		const images = pages.map(page => ({ page, bytes: stores.notebookStore.readImage(chatId, page.file) }))
			.flatMap(({ page, bytes }) => bytes?.length ? [{ type: "image" as const, data: bytes.toString("base64"), mimeType: page.mimeType }] : []);
		// Half an answer would only get half a score.
		if (images.length < pages.length || !answer.solution || (!answer.answer && !images.length)) { save({ model: "none", tries: mostTries }); continue; }
		const chosen = engine(images.length > 0);
		if (!chosen) return "stop";
		const model = `${chosen.model.provider}:${chosen.model.id}`, calls: CallUsage[] = [];
		try {
			const score = await grade({ ...answer, images }, { engine: chosen, signal: AbortSignal.timeout(180_000), onUsage: usage => calls.push(callUsage(usage)) });
			save(score === null ? { model, tries: mostTries, calls } : { model, tries: tries + 1, score, calls });
			failures = 0;
		} catch (error) {
			console.warn(`[second grading] ${answerId} failed:`, (error as Error).message);
			save({ model, tries: tries + 1, calls });
			outcome = "later";
			// One answer can be the problem. Two in a row mean the provider is.
			if (++failures === 2) return "stop";
		}
	}
	return outcome;
}

/** Queue lessons for the second grading, one after the other. Without an id: all of them. */
export function startSecondGrading(chatId?: string) {
	if (process.env.NODE_ENV === "test") return;
	const state = globalCache<{ waiting: Set<string>; running: boolean }>("second-grading", () => ({ waiting: new Set(), running: false }));
	try { for (const id of chatId ? [chatId] : stores.chatStore.listChats().map(chat => chat.id)) state.waiting.add(id); }
	catch (error) { console.error("[second grading] Could not list the lessons:", error); }
	if (state.running) return;
	state.running = true;
	void (async () => {
		const later: string[] = [];
		// A lesson that is added again while it is being graded gets another turn.
		for (const id of state.waiting) {
			state.waiting.delete(id);
			const outcome = await gradeLessonAgain(id).catch(error => {
				console.error("[second grading] Stopped:", error);
				return "stop" as const;
			});
			if (outcome !== "done") later.push(id);
			if (outcome === "stop") break;
		}
		for (const id of later) state.waiting.add(id);
		state.running = false;
	})();
}
