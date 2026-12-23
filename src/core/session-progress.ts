import type { ChatRecord } from "./contracts/chat.ts";
import type { CheckpointStage } from "./question-core.ts";
import type { Check } from "./retention.ts";

const day = 86_400_000;
const afterPracticeLabel = "Check after practice";
export const checkpointRequest = "Give me my next session checkpoint without hints.";
export const checkpointLabels = {
	start: "Starting point", apply: "Fresh application", week: "One-week check", month: "One-month check",
} satisfies Record<CheckpointStage, string>;

export interface Checkpoint {
	stage: CheckpointStage;
	nodeId: string;
	title: string;
	due: number;
	// Only the tutor gets prior cases. Correct answers never enter reports.
	firstQuestion?: string;
	afterPractice?: boolean;
}
export function comparable(c: Check) {
	return !c.skipped && !c.repeated && !c.helped && !!c.grade &&
		c.grade !== "assisted" && c.grade !== "unscorable" && c.scorePercent !== undefined;
}

// Use one chronology for both scheduling and reporting. A replay, a second
// grade or a premature check cannot count twice or advance the timeline.
function progression(checks: Check[], pendingApplication?: Check) {
	const accepted = new Set<Check>();
	let stage: CheckpointStage = "start";
	let first: Check | undefined, application: Check | undefined;
	let due: number | undefined = 0;
	let afterPractice = false;
	for (const c of checks) {
		if (!first && (!c.checkpoint || !comparable(c))) afterPractice = true;
		if (!c.checkpoint) {
			if (stage === "apply" && due === undefined && first && !c.task && !c.skipped && c.at > first.at)
				due = c.at;
			continue;
		}
		if (c.checkpoint !== stage || due === undefined || c.posed < due || c.at < c.posed) continue;
		// During grading only, the tutor may need the next topic in this turn.
		// Do not award provisional credit or include it in a report.
		if (stage === "apply" && c === pendingApplication) {
			application = c;
			due = undefined;
			break;
		}
		if (!comparable(c)) {
			due = c.at + day;
			continue;
		}
		accepted.add(c);
		if (stage === "start") {
			first = c;
			stage = "apply";
			due = undefined;
		} else if (stage === "apply") {
			application = c;
			stage = "week";
			due = c.at + 7 * day;
		} else if (stage === "week") {
			stage = "month";
			due = Math.max(application!.at + 30 * day, c.at + 7 * day);
		} else {
			due = undefined;
			break;
		}
	}
	return { stage, first, application, due, accepted, afterPractice };
}

function byTopic(checks: Check[]) {
	const grouped = new Map<string, Check[]>();
	for (const c of checks) {
		if (!grouped.has(c.nodeId)) grouped.set(c.nodeId, []);
		grouped.get(c.nodeId)!.push(c);
	}
	return grouped;
}

// Move on to a new topic once the current one has a scored application.
// A previously studied topic can get a reference score, never a pre-test.
export function nextCheckpoint(chat: ChatRecord, checks: Check[], now: number, pendingApplication?: Check) {
	if (chat.kind === "practice" || chat.course || !chat.tree?.nodes.length) return;
	const grouped = byTopic(checks);
	const current = checks.findLast(c => !c.task && ((!c.checkpoint && !c.skipped) || c.checkpoint === "start" || c.checkpoint === "apply"))?.nodeId;
	const { nodes, edges } = chat.tree;
	const states = new Map(nodes.map(node => [node.id, progression(grouped.get(node.id) ?? [], pendingApplication)]));
	const active = current ? states.get(current) : undefined;
	const target = active && !active.application ? current : nodes.find(node =>
		!grouped.has(node.id) && edges.every(edge => edge.to !== node.id || states.get(edge.from)?.application)
	)?.id;
	const candidates: Checkpoint[] = [];
	for (const node of nodes) {
		const history = grouped.get(node.id) ?? [];
		if (node.id !== target && !history.some(c => c.checkpoint)) continue;
		const { stage, due, first, afterPractice } = states.get(node.id)!;
		if (due !== undefined) candidates.push({
			nodeId: node.id, title: node.title, stage, due: due || now, firstQuestion: first?.question?.slice(0, 1200),
			afterPractice: stage === "start" && afterPractice,
		});
	}
	// Prioritise overdue follow-ups even if another topic was just introduced.
	const rank = (c: Checkpoint) => c.due > now ? 3 : c.stage === "start" ? 2 : c.stage === "apply" ? 1 : 0;
	return candidates.sort((a,b) => rank(a) - rank(b) || a.due - b.due)[0];
}

export function sessionProgress(chat: ChatRecord, checks: Check[], now: number) {
	const latest = checks.at(-1);
	const next = latest?.checkpoint && latest.needsGrade ? undefined : nextCheckpoint(chat, checks, now);
	const scored: Check[] = [];
	const topics = Array.from(byTopic(checks), ([id, history]) => {
		const { first: starting, application, accepted, afterPractice } = progression(history);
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
	const later = scored.filter(c => c.checkpoint === "week" || c.checkpoint === "month");
	const rated = scored.filter(c => c.confidence !== undefined);
	const mean = (field: "confidence" | "scorePercent") => rated.length
		? Math.round(rated.reduce((n,c) => n + c[field]!, 0) / rated.length) : undefined;
	return {
		id: chat.id, title: chat.title, updatedAt: chat.updatedAt, topics,
		next: next && { label: next.afterPractice ? afterPracticeLabel : checkpointLabels[next.stage], title: next.title, due: next.due,
			ready: next.due <= now, followUp: next.stage !== "start" || checks.some(c => c.checkpoint) },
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
