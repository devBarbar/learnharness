import type { ChatRecord } from "./contracts/chat.ts";
import type { SessionEvidence, SessionEvidenceEvent } from "./session-evidence.ts";
import { failedOutputCallIds, isGoalSession, userFacingTextOf } from "./native-messages.ts";
import type { LhMessage } from "./native-messages.ts";

export function normalizedTask(text: string) {
	// Presentation labels and Markdown emphasis do not make a new task.
	return text.normalize("NFKC").replace(/\x60/g, "")
		.replace(/(^|[\s([{])(\*\*|__)(\S(?:.*?\S)?)\2(?=$|[\s.,!?;:)\]}])/g, "$1$3")
		.replace(/(^|[\s([{])([*_])([^\s*_](?:[^*_\n]*?[^\s*_])?)\2(?=$|[\s.,!?;:)\]}])/g, "$1$3").trim().replace(/\s+/g, " ").toLowerCase()
		.replace(/^(?:#{1,6}\s*)?(?:task|problem|exercise|question|case|aufgabe|frage)(?:\s+\d+)?\s*[:.\-–—]\s*/, "").trim();
}

export function independentVerdict(args: Record<string, unknown>, submitted: boolean, helped: boolean) {
	return submitted && !helped && args.outcome === "solved" && args.rung === null &&
		args.missClass === null && args.retest === false;
}

export function isReferenceTool(name: string) {
	return ["read", "ls", "find", "grep", "list_sessions", "list_propositions"].includes(name);
}

// Only use learner-facing result fields. Do not copy raw calls or images
// into goal history, exports or the tutor prompt.
export function displayedReference(message: LhMessage | import("@earendil-works/pi-ai").ToolResultMessage) {
	if (message.role !== "toolResult" || message.isError) return;
	const output = message.details as { snapshotId?: unknown; caption?: unknown; text?: unknown } | undefined;
	if (message.toolName === "show_image" && output?.snapshotId) {
		return { text: typeof output.caption === "string" ? output.caption : "" };
	}
	if (isReferenceTool(message.toolName)) {
		const text = typeof message.details === "string" ? message.details : output?.text;
		if (typeof text === "string" && text.trim()) return { text };
	}
}

/** Asking for a handwritten line again gives nothing away, but only in these
 * words. Any other reply to submitted work counts as help. */
export function isReadingRequest(text: string) {
	return /^✎ (?:I can[’']t read line \d+(?: on page \d+)?\. Please write it again\.|Ich kann Zeile \d+(?: auf Seite \d+)? nicht lesen\. Bitte schreib sie noch einmal\.)$/.test(text.trim());
}

export function practiceHelp(messages: readonly LhMessage[], sideChats: ChatRecord["sideChats"], start: number, end: number) {
	// Interrupted generations retain ordinary text in the transcript. Failed
	// send_to_user calls do not deliver their arguments.
	const failed = failedOutputCallIds(messages);
	const linked = isGoalSession(messages);
	if (linked && messages.some(m => m.role === "toolResult" && m.toolName === "send_to_user" && m.isError === false)) return true;
	return messages.some(m => displayedReference(m) || (m.role === "assistant" && userFacingTextOf(linked ? m.content.filter(b => b.type === "text") : m.content, failed).some(text => !isReadingRequest(text))))
		|| !!sideChats?.some(thread => thread.messages.some(m => {
			const at = Date.parse(m.at);
			return !Number.isFinite(at) || (at >= start && at <= end);
		}));
}

// Both Today and performance goals must account for the same intervening
// assistance, even when a tutor forgets a hint in its final verdict.
export function practiceEvidence(chat: ChatRecord, evidence: SessionEvidence, verdict: SessionEvidenceEvent, unaidedOpening: boolean) {
	const { pose, verdictPosition: end } = verdict;
	if (!pose || !end) return;
	const reply = chat.messages[end.messageIndex];
	const call = reply?.role === "assistant" ? reply.content[end.partIndex] : undefined;
	if (call?.type !== "toolCall" || call.name !== "conclude") return;
	const submitted = evidence.events.some(e => e.kind === "work" && e.messageIndex < end.messageIndex &&
		e.pose?.messageIndex === pose.messageIndex && e.pose.partIndex === pose.partIndex);
	// A lead-in can give away the method before the first problem. A side
	// request is saved before streaming, but its answer may land after grading.
	const first = evidence.events.find(e => e.kind === "problem");
	const opening = unaidedOpening && first?.messageIndex === pose.messageIndex && first.partIndex === pose.partIndex;
	const start = opening ? 0 : pose.atMs ?? 0;
	// Ordinary Practice allows an orientation line with the pose. Only
	// independent assessments require a completely unaided opening.
	const from = opening ? 0 : pose.messageIndex + 1;
	const helped = practiceHelp(chat.messages.slice(from, end.messageIndex),
		chat.sideChats, start, verdict.atMs ?? Infinity);
	const skipped = verdict.outcome === "movedOn" && !verdict.rung && !verdict.missClass &&
		!call.arguments.retest && !(submitted && helped);
	return { submitted, skipped, independent: independentVerdict(call.arguments, submitted, helped) };
}
