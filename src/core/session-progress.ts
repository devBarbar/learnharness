import { targetWindow } from "./session-target.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import type { CheckpointStage } from "./question-core.ts";
import type { Check } from "./retention.ts";
import { methodReport, type MethodTrial } from "./teaching-method.ts";
import { efficiency, firstDelayedResult, type LearningTotals } from "./learning-efficiency.ts";

const day = 86_400_000;
const hour = day / 24;
const minimumGap = hour / 4;
export const afterPracticeLabel = "Check after practice";
export const checkpointRequest = "Give me my next session checkpoint without hints.";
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
	let afterPractice = false;
	let passed = false;
	let streak = 0;
	let interval = 0;
	for (const c of checks) {
		if (!first && (!c.checkpoint || !comparable(c))) afterPractice = true;
		if (!c.checkpoint) {
			if (!c.skipped) latestPractice = Math.max(latestPractice, c.at);
			if (stage === "apply" && due === undefined && first && !c.task && !c.skipped && c.at > first.at)
				due = c.at;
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
			due = undefined;
		} else {
			if (application && prior) {
				interval = Math.max(0, c.posed - Math.max(prior.at, latestPractice));
				if (interval >= day || c.checkpoint === "week" || c.checkpoint === "month") delayed.set(c, interval);
			}
			if (c.checkpoint === "week") week = c;
			else if (stage === "followup") legacyClosed = true;
			if (stage === "apply") application = c;
			// A skip or an invalid test changes spacing but supplies no
			// evidence to revoke a previously passed prerequisite.
			passed = c.grade === "independent";
			streak = passed ? streak + 1 : 0;
			stage = "followup";
		}
	}
	return { stage, first, application, due, accepted, delayed, afterPractice, last, passed, streak, interval };
}

// Operational spacing policy. Anchor intervals to completed work so opening
// Progress cannot move a due date. A missed window becomes one ready check.
// The last study day supersedes any backlog. Never add work on exam day.
function schedule(state: ReturnType<typeof progression>, window: ReturnType<typeof targetWindow>, now: number) {
	const { stage, due, last, streak, interval } = state;
	if (due === undefined || (window && now >= window.end)) return;
	if (stage !== "followup" && (!last || state.accepted.has(last))) {
		return { stage, due: due || now, reason: stage === "start"
			? state.afterPractice ? "Measure your current level after practice." : "Try this topic before coaching."
			: "Apply what you practised to a new problem without hints." };
	}
	if (!last || (window && due >= window.end)) return;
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
			afterPractice: timing.stage === "start" && state.afterPractice,
		});
	}
	// Prioritise overdue follow-ups even if another topic was just introduced.
	const rank = (c: Checkpoint) => c.due > now ? 3 : c.stage === "start" ? 2 : c.stage === "apply" ? 1 : 0;
	return candidates.sort((a,b) => rank(a) - rank(b) || a.due - b.due);
}

export function sessionProgress(chat: ChatRecord, checks: Check[], now: number) {
	const active = new Set(chat.tree?.nodes.map(n => n.id));
	const current = checks.filter(c => active.has(c.nodeId));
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
		id: chat.id, title: chat.title, updatedAt: chat.updatedAt, topics,
		teaching: methodReport(chat.teaching, trials),
		efficiency: efficiency(measurements),
		targetDate: window?.date, finalWindow: window && now < window.final ? window.final : undefined, targetReached: !!window && now >= window.end,
		next: next && { reason: next.reason, label: next.afterPractice ? afterPracticeLabel : checkpointLabels[next.stage], title: next.title, due: next.due,
			ready: next.due <= now, followUp: next.stage !== "start" || current.some(c => c.checkpoint) },
		delayed: later.length, independent: later.filter(c => c.grade === "independent").length,
		rated: rated.length, confidence: mean("confidence"), score: mean("scorePercent"),
	};
}
export type SessionProgress = ReturnType<typeof sessionProgress>;

export type CardProgress = { active: number; rated: number; again: number; reviews: number };
export function cardProgress(data: {
	propositions: { id: string; archived?: boolean; cues: { lastReviewedAt?: number; deleted?: boolean; latestRating?: number | null }[] }[];
	statistics?: { activity: { count: number }[] };
}): CardProgress {
	const cues = data.propositions.flatMap(p => p.archived ? [] : p.cues.filter(c => !c.deleted));
	return { active: cues.length, rated: cues.filter(c => c.latestRating != null).length,
		again: cues.filter(c => c.latestRating === 1).length,
		reviews: data.statistics?.activity.reduce((sum, d) => sum + d.count, 0) ?? 0 };
}
