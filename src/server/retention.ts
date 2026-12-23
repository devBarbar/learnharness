import type { ChatRecord } from "../core/contracts/chat.ts";
import { lessonChecks, nextReview, retentionReport, type Check } from "../core/retention.ts";
import type { RecallTurn } from "../agent/tools/retention.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { stores } from "./stores.ts";

export function recallTurn(chat: ChatRecord, now = Date.now()): RecallTurn | undefined {
	const local = lessonChecks(chat);
	const last = local.at(-1);
	if (!last) return;
	// Failed and refused questions are not learner answers. Retry must
	// still be able to assess the last successful written submission.
	const latestInput = chat.messages.findLast(m => m.role === "user" ||
		(m.role === "toolResult" && !m.isError && ["quiz", "explain", "ask_user_question"].includes(m.toolName)));
	const answer = last.needsGrade && latestInput?.id === last.answerId ? last : undefined;
	const resume = local.findLast(c => !c.task && !c.skipped)?.title;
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
