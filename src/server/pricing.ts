/** Read-time API-dollar estimates. Pi owns both rates and arithmetic.
 * Catalog resolution is key-independent; no provider dispatch/auth is needed.
 * Never mutate saved native messages: calculateCost mutates its usage.cost.
 */
import { calculateCost, type Api, type Model, type Usage } from "@earendil-works/pi-ai";
import { piBuiltinModels } from "../agent/models.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { CallUsage, ChatRecord, JobRecord, TurnUsage } from "../core/contracts.ts";
import { isSubscriptionModel, sessionCost as foldSessionCost, turnCost as foldTurnCost, jobCost as foldJobCost } from "../core/prices.ts";

const CATALOG_OVERLAY_KEY = Symbol.for("lh.model-catalog-overlay");
let cachedOverlayRef: unknown;
const modelLookupCache = new Map<string, Model<Api> | undefined>();

export function catalogModel(id: string) {
	const colon = id.indexOf(":");
	// Native CLI routing determines billing. Adapter zero-rate placeholders
	// must never become an apparent $0 estimate or subscription classification.
	if (colon < 0 || isSubscriptionModel(id) || [CLAUDE_CODE_PROVIDER, ANTIGRAVITY_PROVIDER, CUSTOM_PROVIDER.id].includes(id.slice(0, colon))) return undefined;
	const overlay = (globalThis as Record<symbol, unknown>)[CATALOG_OVERLAY_KEY];
	if (overlay !== cachedOverlayRef) {
		cachedOverlayRef = overlay;
		modelLookupCache.clear();
	}
	if (modelLookupCache.has(id)) return modelLookupCache.get(id);
	const model = piBuiltinModels().getModel(id.slice(0, colon), id.slice(colon + 1));
	if (modelLookupCache.size > 512) modelLookupCache.clear();
	modelLookupCache.set(id, model);
	return model;
}

export function callCost(call: Partial<CallUsage>, modelId: string): number | null {
	return priceBreakdown(call, catalogModel(modelId))?.total ?? null;
}

export function priceBreakdown(call: Partial<CallUsage>, model: ReturnType<typeof catalogModel>) {
	if (!model || call.inputTokens === undefined || call.outputTokens === undefined) return null;
	const input = call.inputTokens;
	const output = call.outputTokens;
	const cacheRead = call.cacheReadTokens ?? 0;
	const cacheWrite = call.cacheWriteTokens ?? 0;
	const cacheWrite1h = call.cacheWrite1hTokens ?? 0;
	if ([input, output, cacheRead, cacheWrite, cacheWrite1h].some((v) => !Number.isFinite(v) || v < 0) || cacheWrite1h > cacheWrite) return null;
	// Old records discarded this split. Only price them if it cannot affect
	// the result; do not invent short-retention precision from a missing field.
	if (cacheWrite > 0 && call.cacheWrite1hTokens === undefined &&
		[model.cost, ...(model.cost.tiers ?? [])].some((rate) => rate.cacheWrite !== 2 * rate.input)) return null;
	const usage: Usage = {
		input, output, cacheRead, cacheWrite, cacheWrite1h,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const cost = calculateCost(model, usage);
	return Number.isFinite(cost.total) && cost.total >= 0 ? cost : null;
}

export function turnCost(turn: TurnUsage): number | null {
	return foldTurnCost(turn, callCost);
}
export function sessionCost(record: Pick<ChatRecord, "turns">) {
	return foldSessionCost(record, callCost);
}
export function jobCost(job: Pick<JobRecord, "usage">): number | null {
	const usage = job.usage;
	if (!usage || usage.steps < 1) return null;
	const hasCalls = usage.calls?.length === usage.steps;
	if (!hasCalls && usage.steps > 1 && catalogModel(usage.model)?.cost.tiers?.length) return null;
	return foldJobCost(job, callCost);
}
