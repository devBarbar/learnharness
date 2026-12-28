import type { ReasoningStatus } from "./spaced-reasoning.ts";
import { afterPracticeLabel, type SessionProgress } from "./session-progress.ts";
import { setAsideNote } from "./set-aside.ts";

/** After this many finished tests in a day the lesson comes first again. */
export const dailyTests = 5;

export interface NextStep {
	kind: "check" | "review" | "cards" | "return" | "lesson" | "start";
	/** The session it happens in. A review opens its own. */
	id?: string;
	label: string;
	title: string;
	lesson?: string;
	reason: string;
	/** What happens to a question that is still open, and which one it is. */
	note?: string;
	question?: string;
	action: string;
}

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function ago(days: number) {
	return days < 1 ? "earlier today" : days < 2 ? "yesterday" : `${Math.floor(days)} days ago`;
}

function paceText(pace: SessionProgress["pace"]) {
	if (!pace) return "";
	const time = pace.days === 1 ? "The target date is tomorrow." : `${pace.days} days until the target date.`;
	return pace.left ? `${count(pace.left, "topic")} left to start. ${time}` : time;
}

/** One thing to do now, then up to two alternatives. Decided here once, so
 * every device shows the same. New learning is always one of the three. */
export function nextSteps({ sessions, label = (_, title) => title, review, reviewed = false, cards = 0, carded = false, done = 0, last, now }: {
	sessions: SessionProgress[];
	label?: (id: string, title: string) => string;
	review?: ReasoningStatus;
	/** A reasoning review was finished today. */
	reviewed?: boolean;
	cards?: number;
	/** Some cards were reviewed today. A backlog must not hold up the lesson. */
	carded?: boolean;
	/** Tests finished today, across lessons and reviews. */
	done?: number;
	last?: { id: string; title: string; waiting: boolean };
	now: number;
}): NextStep[] {
	const steps: NextStep[] = [];
	// An answer without its feedback comes before any new test in that lesson. The
	// latest lesson says so in its own step.
	const usable = sessions.filter(s => s.open !== "failed" || s.id !== last?.id);
	const missing = "Your last answer is still waiting for feedback.";
	const act = (s: SessionProgress) => s.open === "check" ? "Answer the check" : s.open === "failed" ? "Open the lesson" : "Take the check";
	// Preparing for a date can't wait. Otherwise the longest overdue first.
	const target = (s: SessionProgress) => s.targetReached ? "9999" : s.targetDate ?? "9999";
	const check = usable.filter(s => s.next?.ready && s.next.stage !== "start")
		.sort((a, b) => target(a).localeCompare(target(b)) || a.next!.due - b.next!.due)[0];
	if (check) steps.push({ kind: "check", id: check.id, label: check.next!.label, title: check.next!.title,
		lesson: label(check.id, check.title), reason: check.open === "failed" ? missing : check.next!.reason ?? "",
		...(check.open === "question" && { note: setAsideNote, question: check.openQuestion }),
		action: act(check) });
	if (review?.token && !reviewed) steps.push({ kind: "review", label: "Reasoning review",
		title: "Connect ideas from earlier lessons",
		reason: review.resume ? "You already started this one." : review.due ? "An idea from an earlier lesson is due again."
			: "Use what you learned before in a new problem.",
		action: review.resume ? "Continue the review" : "Start the review" });
	const flashcards: NextStep[] = cards > 0 ? [{ kind: "cards", label: "Flashcards", title: `${count(cards, "card")} due`,
		reason: "Short answers from memory.", action: "Review cards" }] : [];
	if (!carded) steps.push(...flashcards);
	const back = usable.filter(s => s.returning && s.id !== check?.id)
		.sort((a, b) => target(a).localeCompare(target(b)) || a.returning!.since - b.returning!.since)[0];
	if (back) steps.push({ kind: "return", id: back.id, label: afterPracticeLabel, title: back.returning!.title,
		lesson: label(back.id, back.title),
		reason: back.open === "failed" ? missing : `You practised this ${ago((now - back.returning!.since) / 86_400_000)} and haven’t been tested on it since.`,
		...(back.open === "question" && { note: setAsideNote, question: back.openQuestion }), action: act(back) });

	const session = last && sessions.find(s => s.id === last.id);
	const lesson: NextStep = last ? { kind: "lesson", id: last.id, label: steps.length ? "Your lesson" : "Nothing is due. Keep learning",
		title: label(last.id, last.title),
		reason: [session?.open === "failed" ? missing : last.waiting ? "Your tutor is waiting for your answer."
			: "Carry on where you stopped.", paceText(session?.pace)].filter(Boolean).join(" "),
		action: "Continue" }
		: { kind: "start", label: "Your first lesson", title: "What do you want to be able to do?",
			reason: "Your tutor finds your starting point and plans from there.", action: "New session" };
	const at = done >= dailyTests ? 0 : 2;
	const all = [...steps.slice(0, at), lesson, ...steps.slice(at), ...(carded ? flashcards : [])];
	return all.slice(0, 3);
}
