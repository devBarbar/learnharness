import type { Check } from "./retention.ts";

const methods = ["example", "guided"] as const;
export type TeachingMethod = typeof methods[number];
export type TeachingMode = TeachingMethod | "usual" | "compare";
export type TeachingSetting = { mode: TeachingMode; revision: number };
export const defaultTeaching: TeachingSetting = { mode: "usual", revision: 0 };

export function isMethod(value: unknown): value is TeachingMethod {
	return value === "example" || value === "guided";
}

export function isMode(value: unknown): value is TeachingMode {
	return value === "usual" || value === "compare" || isMethod(value);
}

// Assign once, before the first coaching step. Reading a report or changing
// the order of the map must never change a past assignment.
export type OpeningMethod = { method: TeachingMethod; compare: boolean };
export function openingMethod(setting: TeachingSetting | undefined, history: Check[], answer: Check): OpeningMethod | undefined {
	const mode = setting?.mode;
	if (!mode || mode === "usual" || answer.checkpoint !== "start" || answer.skipped ||
		answer.repeated || answer.helped || history.some(c => c !== answer && c.nodeId === answer.nodeId)) return;
	if (isMethod(mode)) return { method: mode, compare: false };
	const last = history.findLast(c => c.trial)?.trial;
	return { method: last === "example" ? "guided" : "example", compare: true };
}

export interface MethodTrial {
	id: string;
	title: string;
	method: TeachingMethod;
	baseline: number;
	result?: { independent: boolean; score: number; hours: number };
}

// One observation per topic. Later retries cannot replace the first miss.
export function methodTrial(first: Check, delayed: Map<Check, number>): MethodTrial | undefined {
	if (!first.trial || first.scorePercent === undefined) return;
	const sample = [...delayed].find(([, gap]) => gap >= 86_400_000);
	return {
		id: first.nodeId, title: first.title, method: first.trial, baseline: first.scorePercent,
		result: sample && { independent: sample[0].grade === "independent", score: sample[0].scorePercent!,
			hours: Math.floor(sample[1] / 3_600_000) },
	};
}

export function methodReport(setting: TeachingSetting = defaultTeaching, trials: MethodTrial[]) {
	const rows = methods.map(method => {
		const assigned = trials.filter(t => t.method === method);
		const scored = assigned.filter(t => t.result);
		return { method, total: assigned.length, scored: scored.length, solved: scored.filter(t => t.result?.independent).length };
	});
	return { ...setting, rows, trials };
}
