import type { NextStep, SessionProgress } from "@/src/core";

/** The step for a session's own next check, as its progress shows it. */
export function checkOf({ id, next, open, openQuestion }: SessionProgress) {
	return { kind: "check" as const, id, title: next!.title, label: next!.label, question: open === "question" ? openQuestion : undefined };
}

/** Asks the server to start a due check or the review, naming what the learner
 * saw, so a tap on something old is refused. Resolves to the lesson
 * to open, and throws a sentence for the screen when something changed. */
export async function startNext(step: Pick<NextStep, "kind"> & Partial<NextStep>, draft?: string): Promise<string> {
	const { kind, id, title, label, question = null } = step;
	const response = await fetch("/api/study", {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify(kind === "review" ? { kind } : { kind, id, title, label, question, draft }),
	}).catch(() => null);
	const result = await response?.json().catch(() => null);
	if (!response?.ok || !/^chat_[\w-]+$/.test(result?.id)) throw new Error(result?.error || "Couldn’t open it. Try again.");
	return result.id;
}
