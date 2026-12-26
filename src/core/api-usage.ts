/** Read-only API equivalents. The four token buckets are disjoint.
 * Reasoning tokens already contribute to output. */
export const usageBuckets = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type UsageAmounts = Record<typeof usageBuckets[number], number>;
export interface ApiTotals {
	tokens: UsageAmounts;
	dollars: UsageAmounts;
	priced: number;
	unpriced: number;
}
export interface UsageRow extends ApiTotals {
	day: string;
	source: string;
	activity: "Chat" | "Background jobs" | "Knowledge graph";
	model: string;
}
export interface ApiRate {
	id: string;
	rates: (UsageAmounts & { inputTokensAbove?: number })[];
}
export interface UsageReport {
	today: string;
	rows: UsageRow[];
	models: Record<string, ApiRate | null>;
	sources: Record<string, { title: string; folder: string | null; session: boolean }>;
	folders: { id: string; name: string; parentId: string | null }[];
	skipped: number;
}

const emptyAmounts = (): UsageAmounts => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
export function emptyApiTotals(): ApiTotals {
	return { tokens: emptyAmounts(), dollars: emptyAmounts(), priced: 0, unpriced: 0 };
}
export function addApiTotals(target: ApiTotals, part: ApiTotals) {
	for (const key of usageBuckets) {
		target.tokens[key] += part.tokens[key];
		target.dollars[key] += part.dollars[key];
	}
	target.priced += part.priced;
	target.unpriced += part.unpriced;
	return target;
}
export function usageAmount(amounts: UsageAmounts) {
	return amounts.input + amounts.output + amounts.cacheRead + amounts.cacheWrite;
}

export function usageDays(today: string, count: number) {
	// Calendar labels from the host, independent of DST or the viewer's time zone.
	const end = Date.parse(today + "T00:00:00Z");
	return Array.from({ length: count }, (_, i) =>
		new Date(end - (count - i - 1) * 86400000).toISOString().slice(0, 10));
}

export function groupUsage(rows: UsageRow[], key: (row: UsageRow) => string) {
	const groups = new Map<string, ApiTotals>();
	for (const row of rows) {
		const id = key(row);
		groups.set(id, addApiTotals(groups.get(id) ?? emptyApiTotals(), row));
	}
	return groups;
}

/** Each item contributes to exactly one child at the current depth. */
export function usageFolderPaths(report: UsageReport) {
	const folders = new Map(report.folders.map(f => [f.id, f]));
	return new Map(Object.entries(report.sources).map(([id, source]) => {
		const path: string[] = [];
		let folder = source.folder;
		while (folder && !path.includes(folder)) {
			const entry = folders.get(folder);
			if (!entry) break;
			path.unshift(folder);
			folder = entry.parentId;
		}
		return [id, path];
	}));
}
