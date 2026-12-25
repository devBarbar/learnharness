import type { Check } from "./retention.ts";

const minute = 60_000;
const hour = 60 * minute;

// Keep numerators and denominators together. Across lessons or methods
// we pool observations, never average rates with different denominators.
export interface LearningTotals {
	topics: number;
	answers: number;
	gain: number;
	timedAnswers: number;
	timedTopics: number;
	timedGain: number;
	timedMs: number;
}

// Only called with a comparable pre-practice baseline. Include all submitted
// checks on this topic up to and including the first eligible return.
export function firstDelayedResult(history: Check[], first: Check, delayed: Map<Check, number>) {
	for (const [check, gap] of delayed) {
		if (gap < 24 * hour) continue;
		let answers = 0, timedAnswers = 0, elapsed = 0;
		for (const c of history) {
			if (c.skipped) continue;
			answers++;
			const duration = c.at - c.posed;
			// Match the planner's ten-minute idle cutoff. A missing pose
			// defaults to the answer time and gives no timing evidence.
			if (duration > 0 && duration <= 10 * minute) {
				timedAnswers++;
				elapsed += duration;
			}
			if (c === check) break;
		}
		const gain = check.scorePercent! - first.scorePercent!;
		const timed = timedAnswers === answers;
		return {
			result: { independent: check.grade === "independent", score: check.scorePercent!, hours: Math.floor(gap / hour) },
			totals: { topics: 1, answers, gain, timedAnswers, timedTopics: Number(timed),
				timedGain: timed ? gain : 0, timedMs: timed ? elapsed : 0 },
		};
	}
}

export function efficiency(reports: LearningTotals[]) {
	const sum = (field: keyof LearningTotals) => reports.reduce((n, r) => n + r[field], 0);
	const answers = sum("answers"), gain = sum("gain"), timedMs = sum("timedMs"), timedGain = sum("timedGain");
	const round = (n: number) => Math.round(n * 10) / 10;
	return {
		topics: sum("topics"), answers, gain, timedAnswers: sum("timedAnswers"), timedTopics: sum("timedTopics"), timedGain, timedMs,
		perTen: answers ? round(gain * 10 / answers) : undefined,
		// Avoid extrapolating a few seconds of work to an entire hour.
		perHour: timedMs >= minute ? round(timedGain * hour / timedMs) : undefined,
	};
}
