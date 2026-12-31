import { targetWindow } from "./session-target.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import type { CheckpointStage } from "./question-core.ts";
import type { Check } from "./retention.ts";
import { methodReport, type MethodTrial } from "./teaching-method.ts";
import { efficiency, firstDelayedResult, type LearningTotals } from "./learning-efficiency.ts";
import { pendingQuestionOf } from "./native-messages.ts";
import { unansweredInput, failedResponseAtEnd } from "./input-events.ts";
import { checkpointRequest, resumedQuestion, returnRequest } from "./set-aside.ts";
import { QUESTION_TOOLS } from "./pending.ts";
export { checkpointRequest, returnRequest } from "./set-aside.ts";

const day = 86_400_000;
const hour = day / 24;
const minimumGap = hour / 4;
export const afterPracticeLabel = "Check after practice";
export const checkpointLabels = {
	start: "Starting point", apply: "Fresh application", followup: "Follow-up check", final: "Final check",
	// Historical attempts retain the labels and timing rules they were given.
	week: "One-week check", month: "One-month check",
} satisfies Record<CheckpointStage, string>;

export interface Checkpoint {
	stage: CheckpointStage;
	nodeId: string;
	title: string;
	due: number;
	reason?: string;
	// Only the tutor gets prior cases. Correct answers never enter reports.
	firstQuestion?: string;
	weakStep?: string;
	afterPractice?: boolean;
}
export function comparable(c: Check) {
	return !c.skipped && !c.repeated && !c.helped && !!c.grade &&
		c.grade !== "assisted" && c.grade !== "unscorable" && c.scorePercent !== undefined;
}

// Replay is independent of the current target. The tutor can pose a new
// follow-up only when the host schedules it. Old weekly/monthly records are
// still checked against the original windows, never used to set future dates.
export function progression(checks: Check[], pendingCheckpoint?: Check) {
	const accepted = new Set<Check>();
	const delayed = new Map<Check, number>();
	let stage: CheckpointStage = "start";
	let first: Check | undefined, application: Check | undefined;
	let last: Check | undefined, week: Check | undefined;
	let latestPractice = 0;
	let legacyUntil = 0;
	let legacyClosed = false;
	let due: number | undefined = 0;
	let uncoached = false;
	let afterPractice = false;
	let passed = false;
	let streak = 0;
	let interval = 0;
	/** Time between the last work on the topic and its application. */
	let applicationGap = 0;
	for (const c of checks) {
		if (!first && (!c.checkpoint || !comparable(c))) afterPractice = true;
		if (!c.checkpoint) {
			if (!c.skipped) latestPractice = Math.max(latestPractice, c.at);
			if (stage === "apply" && first && !c.task && !c.skipped && c.at > first.at &&
				(due === undefined || (uncoached && due > c.at))) due = c.at;
			continue;
		}
		if (c.at < c.posed || due === undefined || c.posed < due) continue;
		if (application) {
			if (c.checkpoint === "week" || c.checkpoint === "month") {
				if (legacyClosed || c.posed < legacyUntil) continue;
			}
			if (c.checkpoint === "week") {
				if (week || c.posed < application.at + 7 * day) continue;
			} else if (c.checkpoint === "month") {
				if (!week || c.posed < Math.max(application.at + 30 * day, week.at + 7 * day)) continue;
			} else if (c.checkpoint !== "followup" && c.checkpoint !== "final") continue;
		} else if (c.checkpoint !== stage) continue;
		// During grading only, preview the next topic without awarding credit.
		if (stage !== "start" && c === pendingCheckpoint) {
			application ??= c;
			passed = true;
			due = undefined;
			break;
		}
		const prior = last;
		last = c;
		uncoached = false;
		due = c.at + minimumGap;
		if (!comparable(c)) {
			if (c.checkpoint === "week" || c.checkpoint === "month") legacyUntil = c.at + day;
			streak = 0;
			continue;
		}
		accepted.add(c);
		if (stage === "start") {
			first = c;
			stage = "apply";
			// Coaching opens the application. Someone who solved the start alone
			// may never need any. And a lesson can move on before it coaches a
			// miss. Neither topic may disappear, so time opens it as well, later
			// for a miss on something that was never taught.
			uncoached = true;
			due = c.at + (c.grade === "independent" || afterPractice ? 1 : 3) * day;
		} else {
			if (application && prior) {
				interval = Math.max(0, c.posed - Math.max(prior.at, latestPractice));
				if (interval >= day || c.checkpoint === "week" || c.checkpoint === "month") delayed.set(c, interval);
			}
			if (c.checkpoint === "week") week = c;
			else if (stage === "followup") legacyClosed = true;
			if (stage === "apply") {
				application = c;
				applicationGap = Math.max(0, c.posed - Math.max(first!.at, prior!.at, latestPractice));
			}
			// A skip or an invalid test changes spacing but supplies no
			// evidence to revoke a previously passed prerequisite.
			passed = c.grade === "independent";
			streak = passed ? streak + 1 : 0;
			stage = "followup";
		}
	}
	return { stage, first, application, applicationGap, due, accepted, delayed, afterPractice, last, passed, streak, interval };
}

// Operational spacing policy. Anchor intervals to completed work so opening
// Progress cannot move a due date. A missed window becomes one ready check.
// The last study day supersedes any backlog. Never add work on exam day.
function schedule(state: ReturnType<typeof progression>, window: ReturnType<typeof targetWindow>, now: number) {
	const { stage, due, last, streak, interval } = state;
	if (due === undefined || (window && (now >= window.end || due >= window.end))) return;
	if (stage !== "followup" && (!last || state.accepted.has(last))) {
		return { stage, due: due || now, reason: stage === "start"
			? state.afterPractice ? "Measure your current level after practice." : "Try this topic before coaching."
			: state.first?.grade === "independent" ? "You solved the first one alone. Confirm it on a new problem."
			: "Apply what you practised to a new problem without hints." };
	}
	if (!last) return;
	const retry = !state.accepted.has(last);
	const weak = retry || !streak;
	const runway = window ? window.end - last.at : Infinity;
	// Successful retrieval widens the gap. A miss or help brings the next
	// attempt forward. Keep one opportunity for a final check on short plans.
	// Size the first gap to the goal. Repeated successes expand from the
	// observed interval. Dividing the remaining time on *every* success
	// would create ever more frequent checks as the deadline approached.
	const initial = window ? Math.min(5 * day, runway / 6) : 3 * day;
	const gap = weak ? Math.min(day, Math.max(2 * hour, runway / 10))
		: Math.min(45, Math.max(1, Math.round((interval ? 2 * interval : initial) / day))) * day;
	const next = new Date(last.at + Math.round(gap));
	if (window) {
		// Prefer a daytime return. These are availability times, never alarms.
		if (next.getHours() >= 21) next.setHours(33, 0, 0, 0);
		else if (next.getHours() < 9) next.setHours(9, 0, 0, 0);
		if (last.checkpoint === "final" && last.posed >= window.final && !retry) return;
		const finalDue = Math.max(due, window.final);
		if (stage === "followup" && (now >= window.final || next.getTime() + (weak ? 6 * hour : day) >= window.final)) {
			return { stage: "final" as const, due: finalDue,
				reason: "One fresh, unaided problem before your target date." };
		}
	}
	return { stage, due: window ? Math.min(next.getTime(), Math.max(due, window.final)) : next.getTime(),
		reason: retry ? "Try a fresh case because the last check couldn’t count."
			: weak ? "Review sooner because the last attempt was not independently correct."
			: window ? "You solved it independently. This gap leaves time for another check before your target."
			: "You solved it independently. Test it again after a break." };
}

export function byTopic(checks: Check[], keyOf = (c: Check) => c.nodeId) {
	const grouped = new Map<string, Check[]>();
	for (const c of checks) {
		const key = keyOf(c);
		if (!grouped.has(key)) grouped.set(key, []);
		grouped.get(key)!.push(c);
	}
	return grouped;
}

// Practising an already applied skill is a detour. Look back only as far
// as the last completed application, so an abandoned start cannot block
// the next topic. A lesson can also be interrupted before its first score.
export function unfinishedTopic(checks: Check[], states = new Map(
	[...byTopic(checks)].map(([id, history]) => [id, progression(history)]),
)) {
	for (let i = checks.length - 1; i >= 0; i--) {
		const c = checks[i]!;
		const state = states.get(c.nodeId);
		if (!state || c.task) continue;
		if (state.application === c) break;
		if (state.application) continue;
		if ((!c.checkpoint && !c.skipped) || c.checkpoint === "start" || c.checkpoint === "apply") return c;
	}
}

// During grading only, the tutor may preview the next topic. Its tool gate
// requires an independent verdict before actually posing the new question.
// A previously studied topic can get a reference score, never a pre-test.
export function nextCheckpoint(chat: ChatRecord, checks: Check[], now: number, pendingCheckpoint?: Check) {
	return checkpointQueue(chat, checks, now, pendingCheckpoint)[0];
}

export function checkpointQueue(chat: ChatRecord, checks: Check[], now: number, pendingCheckpoint?: Check) {
	if (chat.kind === "practice" || chat.course || !chat.tree?.nodes.length) return [];
	const window = targetWindow(chat);
	const grouped = byTopic(checks);
	const { nodes, edges } = chat.tree;
	const states = new Map(nodes.map(node => [node.id, progression(grouped.get(node.id) ?? [], pendingCheckpoint)]));
	// A scored miss is evidence for a retry, never a successful prerequisite.
	// Propagate blocks down the graph but keep prior checks available for repair.
	const children = new Map<string, string[]>();
	for (const { from, to } of edges) {
		if (!children.has(from)) children.set(from, []);
		children.get(from)!.push(to);
	}
	const blocked = new Set<string>();
	const queue = nodes.filter(n => !states.get(n.id)?.passed).map(n => n.id);
	for (const id of queue) for (const child of children.get(id) ?? []) {
		if (blocked.has(child)) continue;
		blocked.add(child);
		queue.push(child);
	}
	const unfinished = unfinishedTopic(checks, states)?.nodeId;
	const target = unfinished && (!blocked.has(unfinished) || states.get(unfinished)?.first) ? unfinished : nodes.find(node =>
		!blocked.has(node.id) && !grouped.has(node.id)
	)?.id ?? nodes.find(node => !blocked.has(node.id) && !grouped.get(node.id)?.some(c => c.checkpoint))?.id;
	const candidates: Checkpoint[] = [];
	for (const node of nodes) {
		const history = grouped.get(node.id) ?? [];
		if (node.id !== target && !history.some(c => c.checkpoint)) continue;
		const state = states.get(node.id)!;
		// Prerequisites gate the starting check. A later setback upstream
		// must not strand a topic already being coached.
		if (blocked.has(node.id) && !state.first) continue;
		const timing = schedule(state, window, now);
		if (timing) candidates.push({
			nodeId: node.id, title: node.title, ...timing, firstQuestion: state.first?.question?.slice(0, 1200),
			weakStep: history.findLast(c => c.grade && !c.skipped)?.miss,
			afterPractice: timing.stage === "start" && state.afterPractice,
		});
	}
	// Prioritise overdue follow-ups even if another topic was just introduced.
	const rank = (c: Checkpoint) => c.due > now ? 3 : c.stage === "start" ? 2 : c.stage === "apply" ? 1 : 0;
	return candidates.sort((a,b) => rank(a) - rank(b) || a.due - b.due);
}

/** The topic practised longest ago that no check has measured yet. Without
 * this it would only return if its lesson happened to touch it again. The
 * learner asks for it, one at a time. It must never queue up inside a lesson. */
export function returningTopic(chat: ChatRecord, checks: Check[], now: number): Checkpoint | undefined {
	if (chat.kind === "practice" || chat.course) return;
	const window = targetWindow(chat);
	if (window && now >= window.end) return;
	const grouped = byTopic(checks);
	return (chat.tree?.nodes ?? []).flatMap(node => {
		const history = grouped.get(node.id) ?? [];
		// An unreadable, assisted or early first check measured nothing, so it stays open. An answer
		// that never got its grade doesn't hold the topic back, except the last one: that still can.
		if (!history.some(c => c.grade && !c.checkpoint && !c.skipped) || progression(history).first ||
			(checks.at(-1)?.needsGrade && checks.at(-1)!.nodeId === node.id)) return [];
		// A dismissed check waits a day too.
		const due = Math.max(...history.filter(c => c.checkpoint || !c.skipped).map(c => c.at)) + day;
		return due <= now ? [{ stage: "start" as const, nodeId: node.id, title: node.title, due, afterPractice: true,
			reason: "Measure your current level after practice." }] : [];
	}).sort((a, b) => a.due - b.due)[0];
}

// The plan has no assessment field. Only a terminal node explicitly named
// as a mock exam is separated from the list of study topics.
export function isMock(title: string) {
	return /^(?:(?:final|timed|full[- ]length|practice)\s+)*(?:mock (?:exam(?:ination)?|test)|practice exam|probeklausur|prüfungssimulation)(?:$|\s*(?:[:(–—-]|\d)|\s+at\s+\d)/i.test(title.trim());
}

/** Topics nobody has touched yet, and the whole days left before the target. */
export function studyPace(chat: ChatRecord, checks: Check[], now: number) {
	const window = targetWindow(chat);
	if (!window || now >= window.end || !chat.tree?.nodes.length) return;
	const touched = new Set(checks.flatMap(c => c.skipped ? [] : [c.nodeId]));
	const topics = chat.tree.nodes.filter(n => !isMock(n.title));
	return { left: topics.filter(n => !touched.has(n.id)).length, topics: topics.length,
		days: Math.round((window.end - new Date(now).setHours(0, 0, 0, 0)) / day) };
}

export function paceInstructions(pace: ReturnType<typeof studyPace>) {
	return pace?.left ? `\nPace: ${pace.left} of ${pace.topics} topics are untouched and ${pace.days} ${pace.days === 1 ? "day remains" : "days remain"}. Use this to choose what comes next and how deep to go. If it cannot all fit, say so once and offer to drop the least important topics.` : "";
}

export const checkLabel = (check: Checkpoint) => check.afterPractice ? afterPracticeLabel : checkpointLabels[check.stage];

/** The opening task of a new topic belongs to the lesson. It is no review. */
export const isReview = (c: Check, checks: Check[]) => !!c.checkpoint && (c.checkpoint !== "start" ||
	checks.some(p => p.chatId === c.chatId && p.nodeId === c.nodeId && !p.skipped && p.at < c.at));

/** When the learner last worked on the lesson itself. A check that came due in it doesn't count. */
function studiedAt(chat: ChatRecord, checks: Check[]) {
	const reviews = new Set(checks.filter(c => isReview(c, checks)).map(c => c.answerId));
	return chat.messages.findLast(m => {
		if (m.role === "user") {
			const text = typeof m.content === "string" ? m.content : m.content.find(p => p.type === "text")?.text;
			return text?.trim() !== checkpointRequest && text?.trim() !== returnRequest;
		}
		return m.role === "toolResult" && !m.isError && (QUESTION_TOOLS as readonly string[]).includes(m.toolName) &&
			!(m.details as { dismissed?: boolean } | undefined)?.dismissed && !reviews.has(m.id);
	})?.timestamp ?? 0;
}

export function sessionProgress(chat: ChatRecord, checks: Check[], now: number) {
	const active = new Set(chat.tree?.nodes.map(n => n.id));
	const current = checks.filter(c => active.has(c.nodeId));
	const question = pendingQuestionOf(chat.messages);
	const returning = returningTopic(chat, current, now);
	const latest = current.at(-1);
	const next = latest?.checkpoint && latest.needsGrade ? undefined : nextCheckpoint(chat, current, now);
	const window = targetWindow(chat);
	const scored: Check[] = [], later: Check[] = [];
	const trials: MethodTrial[] = [];
	const measurements: LearningTotals[] = [];
	const topics = Array.from(byTopic(checks), ([id, history]) => {
		const { first: starting, application, accepted, afterPractice, delayed } = progression(history);
		if (starting && !afterPractice) {
			const sample = firstDelayedResult(history, starting, delayed);
			if (sample) measurements.push(sample.totals);
			if (starting.trial) trials.push({ id, title: starting.title, method: starting.trial,
				baseline: starting.scorePercent!, sample });
		}
		later.push(...delayed.keys());
		scored.push(...accepted);
		let previous: Check | undefined;
		const attempts = history.flatMap((c, i) => {
			const prior = previous;
			if (!c.skipped) previous = c;
			if (!c.checkpoint && !c.task) return [];
			const gap = prior && c.posed >= prior.at ? Math.floor((c.posed - prior.at) / 60000) : undefined;
			const elapsed = application && c.posed >= application.at ? Math.floor((c.posed - application.at) / day) : undefined;
			return [{
				id: c.answerId, at: c.at, gap, elapsed, confidence: c.confidence,
				kind: c.checkpoint === "start" && i > 0 ? afterPracticeLabel : c.checkpoint ? checkpointLabels[c.checkpoint] : c.task === "why" ? "Recall" : "Application review",
				result: c.skipped ? "Skipped" : c.repeated ? "Repeated case" : c.helped ? "Help recorded" :
					c.checkpoint && comparable(c) && !accepted.has(c) ? "Outside schedule" : c.grade ?? "Awaiting grade",
				score: !c.skipped && !c.repeated ? c.scorePercent : undefined,
				change: !afterPractice && c.checkpoint && starting && c !== starting && accepted.has(c)
					? c.scorePercent! - starting.scorePercent! : undefined,
				question: c.question?.slice(0, 360),
			}];
		});
		const guided = history.filter(c => !c.task && !c.checkpoint && !c.skipped);
		const recent = guided.at(-1);
		return { id, title: history[0]!.title, checks: guided.length, latest: recent?.grade, attempts: attempts.reverse() };
	}).reverse();
	const rated = scored.filter(c => c.confidence !== undefined);
	const mean = (field: "confidence" | "scorePercent") => rated.length
		? Math.round(rated.reduce((n,c) => n + c[field]!, 0) / rated.length) : undefined;
	return {
		id: chat.id, title: chat.title, updatedAt: chat.updatedAt, studied: studiedAt(chat, checks), topics,
		...(chat.paused ? { paused: true as boolean } : {}),
		teaching: methodReport(chat.teaching, trials),
		efficiency: efficiency(measurements),
		targetDate: window?.date, finalWindow: window && now < window.final ? window.final : undefined, targetReached: !!window && now >= window.end,
		// A question left open, or an answer still without its feedback. Both need care before a check can start.
		open: failedResponseAtEnd(chat.messages) || unansweredInput(chat.messages) ? "failed" as const : !question ? undefined
			: (question.input as { checkpoint?: unknown }).checkpoint ? "check" as const : "question" as const,
		// The question an unsent draft belongs to.
		openQuestion: resumedQuestion(chat.messages)?.toolCallId ?? question?.toolCallId,
		pace: studyPace(chat, current, now),
		returning: returning && { title: returning.title, since: returning.due - day },
		next: next && { stage: next.stage, reason: next.reason, label: checkLabel(next), title: next.title, due: next.due,
			ready: next.due <= now, followUp: next.stage !== "start" || current.some(c => c.checkpoint) },
		delayed: later.length, independent: later.filter(c => c.grade === "independent").length,
		rated: rated.length, confidence: mean("confidence"), score: mean("scorePercent"),
	};
}
export type SessionProgress = ReturnType<typeof sessionProgress>;

export type CardProgress = { active: number; rated: number; again: number; reviews: number };
export function cardProgress(data: {
	propositions: { id: string; archived?: boolean; cues: { lastReviewedAt?: number; deleted?: boolean; latestRating?: number | null }[] }[];
	statistics?: { activity: { count: number }[]; due?: { count: number }[] };
	decks?: { due: number }[];
}): CardProgress {
	const cues = data.propositions.flatMap(p => p.archived ? [] : p.cues.filter(c => !c.deleted));
	return { active: cues.length, rated: cues.filter(c => c.latestRating != null).length,
		again: cues.filter(c => c.latestRating === 1).length,
		reviews: data.statistics?.activity.reduce((sum, d) => sum + d.count, 0) ?? 0 };
}
