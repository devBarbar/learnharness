import type { Check } from "./retention.ts";
import { efficiency, type firstDelayedResult } from "./learning-efficiency.ts";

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
	sample?: ReturnType<typeof firstDelayedResult>;
}

export function methodReport(setting: TeachingSetting = defaultTeaching, trials: MethodTrial[]) {
	const rows = methods.map(method => {
		const assigned = trials.filter(t => t.method === method);
		const scored = assigned.flatMap(t => t.sample ? [t.sample] : []);
		return { method, total: assigned.length, scored: scored.length, solved: scored.filter(t => t.result.independent).length,
			efficiency: efficiency(scored.map(s => s.totals)) };
	});
	return { ...setting, rows, trials: trials.map(({ sample, ...trial }) => ({ ...trial, result: sample?.result })) };
}
