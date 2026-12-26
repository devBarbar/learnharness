import type { CallUsage, ChatRecord, ExtractionRunUsage, JobRecord } from "../core/contracts.ts";
import { addApiTotals, emptyApiTotals, usageAmount, usageBuckets, type ApiRate, type ApiTotals } from "../core/api-usage.ts";
import { catalogModel, priceBreakdown } from "./pricing.ts";

// Resolve only for estimates. Never change the connection, model selection
// or API-only accounting. CLI aliases don't identify a historical version.
const aliases: Record<string, string[]> = {
	opus: ["claude-opus-5-6", "claude-opus-5-5"],
	sonnet: ["claude-sonnet-5-6", "claude-sonnet-5-5"],
	haiku: ["claude-haiku-5-5"],
	fable: ["claude-fable-5-2"],
};
export function apiModel(id: string) {
	const name = id.slice(id.indexOf(":") + 1);
	if (id.startsWith("claude-code:")) {
		const candidates = Object.hasOwn(aliases, name) ? aliases[name]! : [name];
		for (const candidate of candidates) {
			const model = catalogModel("anthropic:" + candidate);
			if (model) return model;
		}
		return;
	}
	if (id.startsWith("chatgpt:")) return catalogModel("openai:" + name);
	if (id.startsWith("xai-subscription:")) return catalogModel("xai:" + name);
	if (id.startsWith("github-copilot-subscription:")) {
		for (const provider of ["openai", "anthropic", "google", "xai"]) {
			const model = catalogModel(provider + ":" + name);
			if (model) return model;
		}
		return;
	}
	return catalogModel(id);
}

export function apiRate(id: string): ApiRate | null {
	const model = apiModel(id);
	if (!model) return null;
	const { input, output, cacheRead, cacheWrite, tiers } = model.cost;
	return { id: model.provider + ":" + model.id, rates: [{ input, output, cacheRead, cacheWrite }, ...tiers ?? []] };
}

export function estimateCalls(id: string, calls: readonly CallUsage[], aggregate = false): ApiTotals {
	const totals = emptyApiTotals();
	const model = apiModel(id);
	if (!calls.length) totals.unpriced++;
	for (const call of calls) {
		const cost = aggregate && model?.cost.tiers?.length ? null : priceBreakdown(call, model);
		const tokens = { input: call.inputTokens, output: call.outputTokens, cacheRead: call.cacheReadTokens, cacheWrite: call.cacheWriteTokens };
		for (const key of usageBuckets) {
			const n = tokens[key];
			if (n !== undefined && Number.isFinite(n) && n >= 0) totals.tokens[key] += n;
			if (cost) totals.dollars[key] += cost[key];
		}
		if (cost) totals.priced++;
		else totals.unpriced++;
	}
	return totals;
}

export function estimateJob({ usage }: Pick<JobRecord, "usage">) {
	if (!usage || usage.steps < 1) return estimateCalls("", []);
	return usage.calls?.length === usage.steps
		? estimateCalls(usage.model, usage.calls)
		: estimateCalls(usage.model, [usage], usage.steps > 1);
}

export function* graphUsage(runs?: ExtractionRunUsage[]) {
	for (const run of runs ?? []) {
		for (const stage of [run.stages.extractor, run.stages.auditor]) {
			yield { at: run.at, model: stage.model, totals: estimateCalls(stage.model, stage.steps) };
		}
	}
}

function pricedAmount(total: ApiTotals) {
	return total.priced ? usageAmount(total.dollars) : null;
}

export function sessionEstimate(chat: Pick<ChatRecord, "turns" | "extractions">, jobs: JobRecord[]) {
	const total = emptyApiTotals(), background = emptyApiTotals(), graph = emptyApiTotals();
	const turns: Record<string, number | null> = {};
	for (const turn of chat.turns ?? []) {
		const part = estimateCalls(turn.model, turn.steps);
		turns[turn.id] = part.unpriced ? null : pricedAmount(part);
		addApiTotals(total, part);
	}
	for (const job of jobs) addApiTotals(background, estimateJob(job));
	for (const stage of graphUsage(chat.extractions)) addApiTotals(graph, stage.totals);
	addApiTotals(total, background);
	addApiTotals(total, graph);
	return { cost: pricedAmount(total), unpriced: total.unpriced, turns, jobs: pricedAmount(background), graph: pricedAmount(graph) };
}
