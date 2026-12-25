import { planReadiness, weakestRequest } from "../core/plan-readiness.ts";
import { targetWindow } from "../core/session-target.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { lessonChecks, nextReview, retentionReport, type Check } from "../core/retention.ts";
import type { RecallTurn } from "../agent/tools/retention.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { unfinishedTopic, checkpointQueue, nextCheckpoint, checkpointRequest } from "../core/session-progress.ts";
import { stores } from "./stores.ts";
import { openingMethod } from "../core/teaching-method.ts";

export function recallTurn(chat: ChatRecord, now = Date.now()): RecallTurn | undefined {
	const local = lessonChecks(chat);
	const last = local.at(-1);

	// Failed and refused questions are not learner answers. Retry must
	// still be able to assess the last successful written submission.
	const latestInput = chat.messages.findLast(m => m.role === "user" ||
		(m.role === "toolResult" && !m.isError && ["quiz", "explain", "ask_user_question"].includes(m.toolName)));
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
