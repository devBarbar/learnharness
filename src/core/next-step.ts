import type { ReasoningStatus } from "./spaced-reasoning.ts";
import { afterPracticeLabel, type SessionProgress } from "./session-progress.ts";
import { setAsideNote } from "./set-aside.ts";

/** After this many finished tests in a day the lesson comes first again. */
export const dailyTests = 5;

export interface NextStep {
	kind: "check" | "review" | "practice" | "cards" | "return" | "lesson" | "start";
	/** The session it happens in. A review opens its own; practice names the source lesson. */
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

export interface ActiveLesson {
	id: string;
	title: string;
	waiting: boolean;
	/** Last time the learner worked on the lesson itself (ms), 0 if never. */
	studied?: number;
	/** Fallback when studied is 0 (ms). */
	createdAt?: number;
}

export interface MixedPracticeOffer {
	/** Source Teach session ID. */
	id: string;
	title: string;
	concepts: number;
	resume?: boolean;
}

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function ago(at: number, now: number) {
	const d0 = new Date(at); d0.setHours(0, 0, 0, 0);
	const d1 = new Date(now); d1.setHours(0, 0, 0, 0);
	const days = Math.round((d1.getTime() - d0.getTime()) / 86_400_000);
	return days <= 0 ? "earlier today" : days === 1 ? "yesterday" : `${days} days ago`;
}

function paceText(pace: SessionProgress["pace"]) {
	if (!pace) return "";
	const time = pace.days === 1 ? "The target date is tomorrow." : `${pace.days} days until the target date.`;
	return pace.left ? `${count(pace.left, "topic")} left to start. ${time}` : time;
}

/** Sort key putting active upcoming target dates before undated/expired sessions. */
export const targetSortKey = (s?: Pick<SessionProgress, "targetDate" | "targetReached">) =>
	s?.targetReached ? "9999" : s?.targetDate ?? "9999";

/** One thing to do now, then up to two alternatives. Decided here once, so
 * every device shows the same. New learning is always one of the three. */
export function nextSteps({ sessions, label = (_, title) => title, review, reviewed = false, practice, practised = false, cards = 0, carded = false, done = 0, last, lessons, now }: {
	sessions: SessionProgress[];
	label?: (id: string, title: string) => string;
	review?: ReasoningStatus;
	/** A reasoning review was finished today. */
	reviewed?: boolean;
	/** Within-subject interleaved mixed practice candidate for an active lesson. */
	practice?: MixedPracticeOffer;
	/** A mixed practice problem was finished today. */
	practised?: boolean;
	cards?: number;
	/** Some cards were reviewed today. A backlog must not hold up the lesson. */
	carded?: boolean;
	/** Tests finished today, across lessons, reviews and mixed practice. */
	done?: number;
	/** Legacy single-lesson fallback when `lessons` is not provided. */
	last?: { id: string; title: string; waiting: boolean };
	/** All active (non-paused) Teach sessions eligible for rotation. */
	lessons?: ActiveLesson[];
	now: number;
}): NextStep[] {
	const activeSessions = sessions.filter(s => !s.paused);
	const byId = new Map(activeSessions.map(s => [s.id, s]));
	const pausedIds = new Set(sessions.filter(s => s.paused).map(s => s.id));
	const target = targetSortKey;

	// Rotate across all active lessons: upcoming deadlines first, then least-recently-studied.
	const rawLessons: ActiveLesson[] = lessons
		? lessons.filter(l => !pausedIds.has(l.id))
		: last && !pausedIds.has(last.id) ? [last] : [];
	const rotatedLessons = [...rawLessons].sort((a, b) => {
		const sa = byId.get(a.id), sb = byId.get(b.id);
		return target(sa).localeCompare(target(sb))
			|| ((a.studied ?? sa?.studied ?? 0) || (a.createdAt ?? 0)) - ((b.studied ?? sb?.studied ?? 0) || (b.createdAt ?? 0))
			|| a.id.localeCompare(b.id);
	});
	const primaryLesson = rotatedLessons[0];

	const steps: NextStep[] = [];
	// An answer without its feedback comes before any new test in that lesson. The
	// primary rotated lesson says so in its own step.
	const usable = activeSessions.filter(s => s.open !== "failed" || s.id !== primaryLesson?.id);
	const missing = "Your last answer is still waiting for feedback.";
	const act = (s: SessionProgress) => s.open === "check" ? "Answer the check" : s.open === "failed" ? "Open the lesson" : "Take the check";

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

	if (practice && !practised && !pausedIds.has(practice.id)) steps.push({
		kind: "practice", id: practice.id, label: "Mixed practice",
		title: label(practice.id, practice.title),
		reason: practice.resume ? "Continue the mixed practice you started today."
			: `Mix ${count(practice.concepts, "saved idea")} from this lesson without naming the method.`,
		action: practice.resume ? "Continue practice" : "Start practice",
	});

	const flashcards: NextStep[] = cards > 0 ? [{ kind: "cards", label: "Flashcards", title: `${count(cards, "card")} due`,
		reason: "Short answers from memory.", action: "Review cards" }] : [];
	if (!carded) steps.push(...flashcards);

	const back = usable.filter(s => s.returning && s.id !== check?.id)
		.sort((a, b) => target(a).localeCompare(target(b)) || a.returning!.since - b.returning!.since)[0];
	if (back) steps.push({ kind: "return", id: back.id, label: afterPracticeLabel, title: back.returning!.title,
		lesson: label(back.id, back.title),
		reason: back.open === "failed" ? missing : `You practised this ${ago(back.returning!.since, now)} and haven’t been tested on it since.`,
		...(back.open === "question" && { note: setAsideNote, question: back.openQuestion }), action: act(back) });

	const buildLessonStep = (entry: ActiveLesson, index: number): NextStep => {
		const session = byId.get(entry.id);
		const studied = entry.studied ?? session?.studied ?? 0;
		const status = session?.open === "failed" ? missing
			: entry.waiting ? "Your tutor is waiting for your answer."
			: rotatedLessons.length > 1 && studied > 0 ? `Last studied ${ago(studied, now)}.`
			: "Carry on where you stopped.";
		return {
			kind: "lesson", id: entry.id,
			label: index === 0 ? (steps.length ? "Continue learning" : "Nothing is due. Continue learning") : "Other lesson",
			title: label(entry.id, entry.title),
			reason: [status, paceText(session?.pace)].filter(Boolean).join(" "),
			action: "Continue",
		};
	};

	const lessonSteps = rotatedLessons.map(buildLessonStep);
	const primary: NextStep = lessonSteps[0] ?? (sessions.some(s => s.paused)
		? { kind: "start", label: "All lessons are paused", title: "Resume a lesson or start a new one",
			reason: "Resume any paused lesson from its Session progress.", action: "New session" }
		: { kind: "start", label: "Your first lesson", title: "What do you want to be able to do?",
			reason: "Your tutor finds your starting point and plans from there.", action: "New session" });

	const at = done >= dailyTests ? 0 : 2;
	const all = [...steps.slice(0, at), primary, ...steps.slice(at), ...lessonSteps.slice(1), ...(carded ? flashcards : [])];
	return all.slice(0, 3);
}
