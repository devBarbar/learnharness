import type { CallUsage } from "./contracts.ts";
import type { Check } from "./retention.ts";
import { byTopic, isMock, progression, type SessionProgress } from "./session-progress.ts";

// Is the learner learning? Each topic is its own comparison: the first try
// before any teaching against the latest unaided check at least a day later.
// The rules below were fixed before there was enough data to answer, so they
// must not follow the results. docs/learning-measurement.md explains them.
const day = 86_400_000;
/** Topics needed for a solid answer, and for a first direction. */
export const solidTopics = 10;
export const someTopics = 5;
/** A smaller average gain says little about 0–100 scores. */
const smallestGain = 5;
/** Raise this when the scoring rule in agent/tools/retention.ts changes. Every
 *  answer is graded again, and grades by the old rule stop counting. */
export const secondRubric = 1;

/** A grade given without knowing when the answer was written. */
export interface SecondGrade {
	at: number;
	/** The scoring rule it followed. Another number means it has to be given again. */
	rubric: number;
	/** "none" when the learner answered “I don’t know”, which needs no grader. */
	model: string;
	tries: number;
	score?: number;
	chat: string;
	/** What each attempt cost, for the usage page. */
	calls?: GradingCall[];
}
export interface GradingCall extends CallUsage { at: number; model: string }
export type SecondGrades = Record<string, SecondGrade>;
/** The second grade of an answer, if it follows the current scoring rule. */
export const secondScore = (grades: SecondGrades, answerId: string) => grades[answerId]?.rubric === secondRubric ? grades[answerId].score : undefined;
/** One stretch of active study. `at` is its end. */
export interface StudyStretch {
	at: number;
	seconds: number;
	where: "session" | "cards";
	device: "desktop" | "ipad" | "iphone";
	chat?: string;
}
/** A real exam, mock or assignment, graded outside the app. */
export interface RealResult { id: string; at: number; date: string; name: string; percent?: number; passed?: boolean }
export interface CardRecall { count: number; held: number }

/** Flashcard reviews at least a day after the one before, and how many of them the learner still knew. */
export function cardRecall(reviews: { at: number; rating: number; before?: { last_review?: number } }[]): CardRecall {
	const later = reviews.filter(r => r.before?.last_review && r.at - r.before.last_review >= day);
	return { count: later.length, held: later.filter(r => r.rating > 1).length };
}

export interface ProofInput {
	/** Every check of every lesson, in the order it was answered within its lesson. */
	checks: Check[];
	sessions: Pick<SessionProgress, "id" | "title" | "paused" | "pace" | "targetReached">[];
	second: SecondGrades;
	cards?: CardRecall;
	/** Missing until a device has recorded any. */
	study?: StudyStretch[];
	results: RealResult[];
	now: number;
}

// Student's t for a two-sided 95% interval, by degrees of freedom.
const t95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131,
	2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];

export interface Gain { mean: number; low?: number; high?: number }
/** The average difference and the range that holds the true one 95% of the time. */
export function pairedGain(differences: number[]): Gain | undefined {
	const n = differences.length;
	if (!n) return;
	const mean = differences.reduce((sum, d) => sum + d, 0) / n;
	if (n < 2) return { mean };
	const spread = Math.sqrt(differences.reduce((sum, d) => sum + (d - mean) ** 2, 0) / (n - 1));
	const reach = (t95[n - 2] ?? 1.96 + 2.4 / (n - 1)) * spread / Math.sqrt(n);
	return { mean, low: mean - reach, high: mean + reach };
}

/** Active milliseconds between two moments. Two devices open at once count once. */
export function studyTime(stretches: StudyStretch[], from: number, to: number) {
	const spans = stretches.map(s => [Math.max(from, s.at - s.seconds * 1000), Math.min(to, s.at)] as const)
		.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
	let total = 0, reached = from;
	for (const [start, end] of spans) {
		total += Math.max(0, end - Math.max(start, reached));
		reached = Math.max(reached, end);
	}
	return total;
}

type Verdict = "none" | "early" | "up" | "unclear" | "yes" | "no";
const titles: Record<Verdict, string> = {
	none: "Is it working? No answer yet",
	early: "Is it working? Too early to say",
	up: "It looks like it’s working",
	unclear: "No clear gain so far",
	yes: "Yes, you’re learning",
	no: "You haven’t gained so far",
};

interface Blind { pairs: number; gain?: Gain }
/** A few answers can lack a second grade for good, such as a lost picture. */
const covered = (blind: Blind, n: number) => blind.pairs >= Math.max(2, 0.8 * n);
/** The second grading contradicts the tutor. Half of the topics are enough for that. */
const contradicted = (blind: Blind, n: number) => blind.pairs >= Math.max(2, 0.5 * n) && blind.gain!.mean <= 0;

function judge(n: number, tutor: Gain | undefined, blind: Blind): Verdict {
	if (!tutor) return "none";
	if (n < someTopics) return "early";
	if (tutor.mean <= 0) return n < solidTopics ? "unclear" : "no";
	if (tutor.mean < smallestGain || contradicted(blind, n)) return "unclear";
	return n >= solidTopics && tutor.low! > 0 && covered(blind, n) && blind.gain!.mean >= smallestGain && blind.gain!.low! > 0 ? "yes" : "up";
}

const method = `Each topic is compared with itself: your first try before any teaching against your latest check at least a day later, on a new question and without help. The app says yes only from ${solidTopics} topics on, if the average gain is at least ${smallestGain} points and unlikely to be chance, for the tutor’s scores and for a second grading. That second grading is done by AI that sees neither when you answered nor the tutor’s score. Tutor and second grading can still share a blind spot, so real results count most.`;

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export function durationText(ms: number) {
	const minutes = Math.round(ms / 60_000), hours = Math.floor(minutes / 60);
	return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

function explain(verdict: Verdict, n: number, tutor: Gain | undefined, blind: Blind) {
	if (!tutor) return "The answer comes from topics you tried before any teaching and answered again at least a day later. There are none yet.";
	// 4.6 points are too few, and must not read as 5.
	const change = Math.abs(tutor.mean) < 10 ? Math.round(tutor.mean * 10) / 10 : Math.round(tutor.mean), average = n === 1 ? "" : "on average ";
	const compared = `${average}you scored ${change ? `${many(Math.abs(change), "point")} ${change > 0 ? "higher" : "lower"}` : "the same"} a day or more later ${change ? "than" : "as"} on your first try`;
	if (verdict === "early") return `${many(n, "topic")} ${n === 1 ? "counts" : "count"} so far: ${compared}. A solid answer needs ${solidTopics}.`;
	const start = `On ${many(n, "topic")} ${compared}.`;
	if (verdict === "yes") return start + " That’s unlikely to be chance, and a second grading that doesn’t know when you answered confirms it.";
	if (verdict === "no") return start;
	if (tutor.mean > 0 && contradicted(blind, n)) return start + ` A second grading that doesn’t know when you answered doesn’t show that gain${blind.pairs < n ? `. It covers ${blind.pairs} of these topics so far` : ""}.`;
	if (n < solidTopics) return start + ` A solid answer needs ${many(solidTopics - n, "more topic")}.`;
	if (tutor.low! <= 0) return start + " The results still differ too much between topics to be sure.";
	if (tutor.mean < smallestGain) return start + " That’s too little to call it a gain.";
	return start + (covered(blind, n) ? " The second grading doesn’t clearly confirm it yet." : " The second grading isn’t finished yet.");
}

/** Whether the topics left still fit before the target at the current rate. */
function paceOf(session: ProofInput["sessions"][number], histories: Check[][], now: number) {
	const { pace } = session;
	if (!pace?.left || session.paused || session.targetReached) return;
	const starts = histories.flatMap(h => isMock(h[0]!.title) ? [] : h.find(c => !c.skipped)?.at ?? []);
	if (!starts.length) return;
	// A young plan is measured since it began, but never on less than a week.
	const span = Math.min(14 * day, Math.max(7 * day, now - Math.min(...starts)));
	const weekly = starts.filter(at => at >= now - span).length * 7 * day / span;
	const needed = pace.left / Math.max(1, pace.days) * 7;
	const amount = pace.days < 7 ? "" : ` That takes ${many(Math.ceil(needed), "new topic")} a week. You’re at about ${Math.round(weekly)}.`;
	return { label: session.title, value: weekly < needed ? "Behind" : "On pace",
		note: `${pace.left} of ${pace.topics} topics without an answer yet, ${many(pace.days, "day")} left.${amount}` };
}

export interface ProofFact { label: string; value: string; note?: string }
export interface ProofTopic { id: string; title: string; session: string; first: { at: number; score: number }; later?: { at: number; score: number; alone: boolean; days: number } }

export function learningProof({ checks, sessions, second, cards, study, results, now }: ProofInput) {
	const byId = new Map(sessions.map(s => [s.id, s]));
	const mine = checks.filter(c => byId.has(c.chatId));
	const topics: ProofTopic[] = [], perSession = new Map<string, Check[][]>();
	const differences: number[] = [], blindDifferences: number[] = [];
	const late: { check: Check; gap: number }[] = [];
	let waiting = 0;
	for (const [id, history] of byTopic(mine, c => c.chatId + "/" + c.nodeId)) {
		const session = byId.get(history[0]!.chatId)!;
		// A topic the plan no longer has still shows what was learned, but nothing is left to do for it.
		const { dropped } = history[0]!;
		if (!dropped) perSession.set(session.id, [...perSession.get(session.id) ?? [], history]);
		const { first, afterPractice, application, applicationGap, delayed } = progression(history);
		// The first new case after teaching counts as well, if it came a day or more after the last work.
		const later = [...application ? [[application, applicationGap] as const] : [], ...delayed].flatMap(([check, gap]) => gap >= day ? [{ check, gap }] : []);
		late.push(...later);
		// A topic practised before its first check has nothing to compare with.
		if (!first || afterPractice) continue;
		const last = later.at(-1);
		topics.push({ id, title: history[0]!.title, session: session.title, first: { at: first.at, score: first.scorePercent! },
			...(last && { later: { at: last.check.at, score: last.check.scorePercent!, alone: last.check.grade === "independent", days: Math.floor(last.gap / day) } }) });
		if (!last) {
			if (!dropped && !session.paused && !session.targetReached) waiting++;
			continue;
		}
		differences.push(last.check.scorePercent! - first.scorePercent!);
		const before = secondScore(second, first.answerId), after = secondScore(second, last.check.answerId);
		if (before !== undefined && after !== undefined) blindDifferences.push(after - before);
	}
	const pairs = differences.length, gain = pairedGain(differences);
	const blind: Blind = { pairs: blindDifferences.length, gain: pairedGain(blindDifferences) };
	const verdict = judge(pairs, gain, blind);

	const again = mine.flatMap(c => {
		const score = secondScore(second, c.answerId);
		return c.scorePercent !== undefined && score !== undefined && second[c.answerId]!.model !== "none" ? [score - c.scorePercent] : [];
	});
	const apart = again.length ? again.reduce((sum, d) => sum + Math.abs(d), 0) / again.length : undefined;
	const alone = late.filter(l => l.check.grade === "independent").length;
	const week = late.filter(l => l.gap >= 7 * day);
	const facts: ProofFact[] = [
		{ label: "Solved alone a day or more later", value: late.length ? `${alone} of ${late.length}` : "None yet",
			...(week.length && { note: `After a week or more: ${week.filter(l => l.check.grade === "independent").length} of ${week.length}` }) },
		...(cards?.count ? [{ label: "Cards remembered a day or more later", value: `${cards.held} of ${cards.count}` }] : []),
		...(waiting ? [{ label: "Topics still missing that later check", value: String(waiting) }] : []),
		{ label: "Active study time, last 7 days", value: study ? durationText(studyTime(study, now - 7 * day, now)) : "Not recorded yet" },
		...(apart !== undefined ? [{ label: "Second grading", value: `${many(Math.round(apart), "point")} apart`,
			note: `${many(again.length, "answer")} graded again by AI that doesn’t know when you wrote them` }] : []),
		...sessions.flatMap(s => paceOf(s, perSession.get(s.id) ?? [], now) ?? []),
	];
	return {
		verdict, title: titles[verdict], method, note: explain(verdict, pairs, gain, blind),
		pairs, needed: solidTopics, gain, blind: { ...blind, answers: again.length, apart },
		later: { count: late.length, alone, week: week.length, weekAlone: week.filter(l => l.check.grade === "independent").length },
		waiting, facts,
		// Topics with an answer to the question first, the latest on top.
		topics: topics.sort((a, b) => (b.later?.at ?? 0) - (a.later?.at ?? 0) || b.first.at - a.first.at),
		results: [...results].sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at),
	};
}
export type LearningProof = ReturnType<typeof learningProof>;
