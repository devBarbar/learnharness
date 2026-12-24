import type { ChatRecord } from "./contracts/chat.ts";
import type { Check } from "./retention.ts";
import { afterPracticeLabel, byTopic, checkpointLabels, checkpointQueue, progression } from "./session-progress.ts";
import { targetWindow } from "./session-target.ts";

export const weakestRequest = "Help me study my weakest topic from the plan.";
export type ReadinessLevel = "confirmed" | "recheck" | "weak" | "unscored";

function needsWork(check: Check) {
	return !check.skipped && !check.repeated && (check.helped || check.grade === "assisted" ||
		check.grade === "partial" || check.grade === "missed" || check.grade === "misconception");
}

// Use the same accepted attempts and spacing rules as Progress. A recent
// struggle can lower readiness, but guided practice never earns a green mark.
function assess(history: Check[], end?: number) {
	const state = progression(history);
	const accepted = [...state.accepted];
	const last = accepted.at(-1);
	const since = last ? history.slice(history.lastIndexOf(last) + 1) : history;
	const lastPractice = since.findLast(c => !c.skipped && !c.repeated && (c.helped || (c.grade && c.grade !== "unscorable")));
	const struggling = !!lastPractice && needsWork(lastPractice);
	let level: ReadinessLevel = "unscored";
	if (last) {
		level = struggling || last.grade !== "independent" ? "weak"
			: state.delayed.has(last) && !since.some(needsWork) ? "confirmed" : "recheck";
	}
	const attempts = history.flatMap(c => {
		if (!c.checkpoint && !c.task) return [];
		const counts = state.accepted.has(c);
		return [{
			at: c.at, kind: c.checkpoint === "start" && state.afterPractice ? afterPracticeLabel
				: c.checkpoint ? checkpointLabels[c.checkpoint] : c.task === "why" ? "Recall" : "Application review",
			result: c.skipped ? "Skipped" : c.repeated ? "Repeated case" : c.helped ? "Help recorded"
				: c.grade === "independent" && state.delayed.has(c) ? "Independent after a delay"
				: c.checkpoint && c.scorePercent !== undefined && !counts && c.grade !== "assisted" ? "Outside schedule"
				: c.grade ?? "Awaiting grade",
			score: counts ? c.scorePercent : undefined,
		}];
	}).reverse();
	const practice = history.filter(c => !c.skipped && !c.task && !c.checkpoint);
	return {
		finalAccepted: last?.checkpoint === "final" && last === state.last,
		tooLate: end !== undefined && state.due !== undefined && state.due >= end,
		level, score: last?.scorePercent, struggling, attempts,
		practice: practice.length, latest: practice.at(-1)?.grade,
		change: last && state.first && last !== state.first && !state.afterPractice
			? last.scorePercent! - state.first.scorePercent! : undefined,
	};
}

/** When a topic's mark changed, oldest first. Each step sees only what had
 * been saved by then, so a replay never borrows later results. */
export function readinessSteps(history: Check[]) {
	const steps: { at: number; level: ReadinessLevel }[] = [];
	history.forEach((check, i) => {
		const { level } = assess(history.slice(0, i + 1));
		if (level !== steps.at(-1)?.level) steps.push({ at: check.at, level });
	});
	return steps;
}

// The plan has no assessment field. Only a terminal node explicitly named
// as a mock exam is separated from the list of study topics.
function isMock(title: string) {
	return /^(?:(?:final|timed|full[- ]length|practice)\s+)*(?:mock (?:exam(?:ination)?|test)|practice exam|probeklausur|prüfungssimulation)(?:$|\s*(?:[:(–—-]|\d)|\s+at\s+\d)/i.test(title.trim());
}

export function planReadiness(chat: ChatRecord, checks: Check[], now: number) {
	const target = targetWindow(chat);
	const ended = !!target && now >= target.end;
	const latest = checks.at(-1);
	const pending = !!latest?.checkpoint && !!latest.needsGrade;
	const queue = checkpointQueue(chat, checks, now);
	const upcoming = new Map(queue.map(c => [c.nodeId, c]));
	const grouped = byTopic(checks);
	const parents = new Set(chat.tree?.edges.map(e => e.from));
	const topics = (chat.tree?.nodes ?? []).map(node => {
		const history = grouped.get(node.id) ?? [];
		const { finalAccepted, tooLate, ...summary } = assess(history, target?.end);
		const check = upcoming.get(node.id);
		const next = ended ? "Target date reached" : pending ? "Waiting for grading"
			: check ? check.afterPractice ? afterPracticeLabel : checkpointLabels[check.stage]
			: !history.length ? "After earlier topics"
			: finalAccepted ? "Final check complete"
			: tooLate ? "No further check fits before the target date" : "After practice";
		return {
			id: node.id, title: node.title, mock: !parents.has(node.id) && isMock(node.title), ...summary,
			next, due: pending ? undefined : check?.due, reason: pending ? undefined : check?.reason,
		};
	});
	// Never pull a future check forward. If a struggling topic isn't due,
	// coach it instead. Prioritize a current difficulty, then a due check
	// and the lower independent score. Ties stay in plan order.
	const urgent = (item: typeof topics[number]) => item.due !== undefined && item.due <= now;
	const priority = (item: typeof topics[number]) => item.level === "weak" ? 0 : item.struggling ? 1 : 2;
	const weakest = ended || pending ? undefined : topics.filter(t =>
		!t.mock && (priority(t) < 2 || (t.level === "recheck" && urgent(t))))
		.sort((a,b) => priority(a) - priority(b) || Number(urgent(b)) - Number(urgent(a)) ||
			(a.score ?? 101) - (b.score ?? 101))[0];
	return { topics, ended, pending, weakest: weakest?.id };
}

export type PlanReadiness = ReturnType<typeof planReadiness>;
export type TopicReadiness = PlanReadiness["topics"][number];
