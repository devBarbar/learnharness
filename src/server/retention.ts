import { planReadiness, weakestRequest } from "../core/plan-readiness.ts";
import { targetWindow } from "../core/session-target.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { lessonChecks, nextReview, retentionReport, type Check } from "../core/retention.ts";
import { owedQuestion } from "../core/set-aside.ts";
import type { RecallTurn } from "../agent/tools/retention.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { unfinishedTopic, checkpointQueue, nextCheckpoint, checkpointRequest, returningTopic, returnRequest } from "../core/session-progress.ts";
import { stores } from "./stores.ts";
import { openingMethod } from "../core/teaching-method.ts";

// Failed and refused questions are not learner answers. Retry must
// still be able to assess the last successful written submission.
const latestInputOf = (chat: ChatRecord) => chat.messages.findLast(m => m.role === "user" ||
	(m.role === "toolResult" && !m.isError && ["quiz", "explain", "ask_user_question"].includes(m.toolName)));

/** `again`: the learner asked for the reply once more. */
export function recallTurn(chat: ChatRecord, now = Date.now(), again = false): RecallTurn | undefined {
	const turn = planRecall(chat, now), latest = latestInputOf(chat);
	if (latest?.role !== "toolResult") return turn;
	const checks = lessonChecks(chat);
	const setAside = owedQuestion(chat.messages, new Set(checks.filter(c => c.checkpoint && c.grade === "independent").map(c => c.answerId)));
	// The learner asked for one check. Whatever else is due waits until the
	// lesson is back where they left it.
	const back = setAside && { setAside: { tool: setAside.tool, input: setAside.input }, checkpoint: undefined, due: undefined };
	// Exactly the second low answer in a row. A start below 40% already had its smaller task.
	const low = (c?: Check, limit = 50) => (c?.scorePercent ?? 100) < limit;
	const struggles = (answer: Check) => {
		const before = checks.filter(c => c.nodeId === answer.nodeId && c.answerId !== answer.answerId && !c.skipped).slice(-2), last = before.at(-1);
		return low(last) && !(before.length > 1 && low(before[0])) && !(last?.checkpoint === "start" && low(last, 40));
	};
	const { answer } = turn ?? {};
	if (!answer) {
		// Feedback that arrived before the reply broke off is not repeated. A grade that asked for a pause ends the turn.
		const said = chat.messages.slice(chat.messages.indexOf(latest) + 1);
		const interrupted = again && said.some(m => m.role === "assistant" && m.stopReason === "toolUse") &&
			!said.some(m => m.role === "toolResult" && (m.details as { pause?: unknown } | undefined)?.pause === true);
		// “I don’t know” counts as 0% and needs no grade, so nothing else would ask for the smaller task.
		const unknown = (latest.details as { dontKnow?: boolean } | undefined)?.dontKnow ? checks.find(c => c.answerId === latest.id) : undefined;
		const smaller = !!unknown && (unknown.checkpoint === "start" || struggles(unknown));
		return back || interrupted || smaller ? { ...turn, ...(smaller && turn?.checkpoint?.nodeId === unknown.nodeId && { checkpoint: undefined }), ...back,
			...(interrupted && { interrupted }), ...(smaller && { smaller }) } : turn;
	}
	return { ...turn, ...back, ...(struggles(answer) && { struggling: true }) };
}

function planRecall(chat: ChatRecord, now: number): RecallTurn | undefined {
	const local = lessonChecks(chat);
	const last = local.at(-1);

	const latestInput = latestInputOf(chat);
	const answer = last?.needsGrade && latestInput?.id === last.answerId ? last : undefined;
	if (answer?.checkpoint === "start" && !chat.course) {
		const opening = openingMethod(chat.teaching, local, answer);
		if (opening) return { answer, opening };
	}
	const unfinished = unfinishedTopic(local);
	const resume = answer?.task
		? unfinished?.title ?? local.findLast(c => !c.task && !c.checkpoint && !c.skipped)?.title
		: unfinished?.nodeId !== answer?.nodeId ? unfinished?.title : undefined;
	// The next topic may follow either an application or a delayed check.
	// Preview the opening question only. The grade gates it in the tutor.
	if (answer?.checkpoint && answer.checkpoint !== "start" && !answer.helped && !answer.repeated) {
		const next = nextCheckpoint(chat, local, now, answer);
		if (next?.stage === "start" && next.due <= now) return { answer, resume, checkpoint: next };
	}
	const request = latestInput?.role === "user" && (typeof latestInput.content === "string"
		? latestInput.content : latestInput.content.find(p => p.type === "text")?.text)?.trim();
	const requested = request === checkpointRequest;
	if (request === returnRequest) {
		const back = returningTopic(chat, local, now);
		if (back) return { checkpoint: back, requested: true };
	}
	if (request === weakestRequest && !chat.course && chat.kind !== "practice") {
		const report = planReadiness(chat, local, now);
		const topic = report.topics.find(t => t.id === report.weakest);
		if (!topic) return { noWeakTopic: true };
		const due = checkpointQueue(chat, local, now).find(c => c.nodeId === topic.id && c.due <= now);
		return due ? { checkpoint: due, requested: true } : { coach: { id: topic.id, title: topic.title }, resume: unfinished?.nodeId !== topic.id ? unfinished?.title : undefined };
	}
	const scheduled = nextCheckpoint(chat, local, now);
	// Outside that transition, finish coaching the current answer before
	// another check. Keep adaptive retrieval available between checkpoints.
	const repair = last?.checkpoint && last.answerId === latestInput?.id && last.grade !== "independent";
	if (scheduled && scheduled.due <= now && !repair) {
		return { answer, resume, checkpoint: scheduled, requested };
	}
	if (!last) return;
	// The session calendar replaces the short adaptive review prompt for dated goals.
	if (targetWindow(chat)) return { answer, resume };
	if (last.checkpoint && now - last.at < 15 * 60_000) return { answer, resume };
	if (last.task && now - last.at < 15 * 60_000) return { answer, resume };

	// Only numeric evidence from other lessons affects the shared prior.
	// Keep titles, content and eligible questions scoped to this lesson.
	const checks: Check[] = [...local];
	stores.chatStore.listChats(other => {
		if (other.id !== chat.id && other.kind !== "practice") {
			checks.push(...lessonChecks({ ...other, messages: projectNativePoseMessages(other) }));
		}
		return other.messages;
	});
	return { answer, resume, due: nextReview(retentionReport(checks), local, now) };
}
