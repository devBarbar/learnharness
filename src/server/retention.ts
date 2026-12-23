import { targetWindow } from "../core/session-target.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { lessonChecks, nextReview, retentionReport, type Check } from "../core/retention.ts";
import type { RecallTurn } from "../agent/tools/retention.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { nextCheckpoint, checkpointRequest } from "../core/session-progress.ts";
import { stores } from "./stores.ts";

export function recallTurn(chat: ChatRecord, now = Date.now()): RecallTurn | undefined {
	const local = lessonChecks(chat);
	const last = local.at(-1);

	// Failed and refused questions are not learner answers. Retry must
	// still be able to assess the last successful written submission.
	const latestInput = chat.messages.findLast(m => m.role === "user" ||
		(m.role === "toolResult" && !m.isError && ["quiz", "explain", "ask_user_question"].includes(m.toolName)));
	const answer = last?.needsGrade && latestInput?.id === last.answerId ? last : undefined;
	const resume = local.findLast(c => !c.task && !c.checkpoint && !c.skipped)?.title;
	// The next topic may follow either an application or a delayed check.
	// Preview the opening question only. The grade gates it in the tutor.
	if (answer?.checkpoint && answer.checkpoint !== "start" && !answer.helped && !answer.repeated) {
		const next = nextCheckpoint(chat, local, now, answer.checkpoint === "apply" ? answer : undefined);
		if (next?.stage === "start" && next.due <= now) return { answer, resume, checkpoint: next };
	}
	const scheduled = nextCheckpoint(chat, local, now);
	const requested = latestInput?.role === "user" && (typeof latestInput.content === "string"
		? latestInput.content : latestInput.content.find(p => p.type === "text")?.text)?.trim() === checkpointRequest;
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
