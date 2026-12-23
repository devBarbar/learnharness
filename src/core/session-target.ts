import type { ChatRecord } from "./contracts/chat.ts";

// A target uses a calendar date. The shared tutor host owns
// the study calendar, including daylight-saving changes. The date itself
// is reserved for the exam.
export function studyDate(now: number) {
	const d = new Date(now);
	return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

export function validTarget(value: unknown): value is string {
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
		studyDate(new Date(value + "T12:00:00").getTime()) === value;
}

export function sessionTarget(chat: ChatRecord): string | undefined {
	// An explicit edit wins over a date agreed in the opening conversation.
	// Clearing the date must never reactivate that older agreement.
	if (chat.targetDate !== undefined) return validTarget(chat.targetDate) ? chat.targetDate : undefined;
	const handoff = chat.messages.find(m => m.role === "toolResult" && m.toolName === "probe_done" && !m.isError &&
		(m.details as {ok?: boolean} | undefined)?.ok === true);
	const date = handoff?.role === "toolResult" && (handoff.details as {targetDate?: unknown}).targetDate;
	return validTarget(date) ? date : undefined;
}

export function targetWindow(chat: ChatRecord) {
	const date = sessionTarget(chat);
	if (!date) return;
	const end = new Date(date + "T00:00:00");
	const final = new Date(end);
	final.setDate(final.getDate() - 1);
	final.setHours(9);
	return { date, end: end.getTime(), final: final.getTime() };
}

export function targetInstructions(chat: ChatRecord, now: number) {
	if (chat.kind === "practice" || chat.course) return "";
	const target = targetWindow(chat);
	const today = studyDate(now);
	const context = target ? target.end <= now
		? "The target date " + target.date + " has arrived. Do not schedule more checks. Offer a date change in Session progress if needed."
		: "The agreed target is " + target.date + ". Leave that day free. Confirm it when presenting the plan. Prioritise the most important skills and leave time for unaided practice before then."
		: "Use performance-based spacing with no deadline. When agreeing on an exam or other time-sensitive goal with no date yet, ask once when it is and offer No deadline. If the learner names a deadline, confirm the full date and include it in probe_done. Clarify ambiguity. Never infer a deadline from an example, upload or quoted material.";
	return "\n\n## Session timing\nToday is " + today + ". " + context +
		" Only the host schedules checkpoints. For later date edits use Session progress. Do not promise reminders.";
}
