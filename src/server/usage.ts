import { addApiTotals, type ApiTotals, type UsageReport, type UsageRow } from "../core/api-usage.ts";
import type { ChatRecord } from "../core/contracts.ts";
import { sourceFileLabel } from "../core/source-label.ts";
import { placementOf } from "../core/source-organization.ts";
import { chatsSignature, getChatFileKey, readSavedChatsForEvidence } from "../store/chats.ts";
import { graphSourcesStatKey } from "../store/graph.ts";
import { jobsSignature, savedJobsForUsage } from "../store/jobs.ts";
import { sourceOrganizationStatKey } from "../store/source-organization.ts";
import { globalCache } from "../store/fs-cache.ts";
import { learningStore } from "../store/learning.ts";
import { apiRate, estimateCalls, estimateJob, graphUsage, sessionEstimate } from "./api-estimate.ts";
import { sessionCost } from "./pricing.ts";
import { stores } from "./stores.ts";

export function sessionPricing(chat: Pick<ChatRecord, "id" | "turns" | "extractions">) {
	const chatKey = getChatFileKey(chat.id);
	const jobKey = jobsSignature();
	if (chatKey !== null) {
		const cache = globalCache<Map<string, { sig: string; turnsRef: unknown; extRef: unknown; value: ReturnType<typeof computeSessionPricing> }>>("session-pricing", () => new Map());
		const sig = `${chatKey}|${jobKey}`;
		const hit = cache.get(chat.id);
		if (hit && hit.sig === sig && hit.turnsRef === chat.turns && hit.extRef === chat.extractions) return hit.value;
		const value = computeSessionPricing(chat);
		if (cache.size > 128) cache.clear();
		cache.set(chat.id, { sig, turnsRef: chat.turns, extRef: chat.extractions, value });
		return value;
	}
	return computeSessionPricing(chat);
}

function computeSessionPricing(chat: Pick<ChatRecord, "id" | "turns" | "extractions">) {
	return { ...sessionCost(chat), apiEstimate: sessionEstimate(chat, stores.jobStore.listJobs(chat.id)) };
}

function calendarDay(date: Date) {
	return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

/** Project only daily aggregates and display metadata. No transcript, result,
 * file path, or credential belongs in the usage response. */
export async function usageReport(signal: AbortSignal): Promise<UsageReport> {
	signal.throwIfAborted();
	const today = calendarDay(new Date());
	const key = [today, chatsSignature(), jobsSignature(), graphSourcesStatKey(), sourceOrganizationStatKey(), learningStore.statKey()].join("##");
	const cache = globalCache<{ key?: string; value?: UsageReport }>("usage-report", () => ({}));
	if (cache.key === key && cache.value) return cache.value;

	const organization = stores.sourceOrganizationStore.read();
	const sources: UsageReport["sources"] = Object.create(null);
	const models: UsageReport["models"] = Object.create(null);
	const rows = new Map<string, UsageRow>();
	let skipped = 0;
	function source(id: string, title: string, session: boolean) {
		sources[id] = { title, session, folder: placementOf(organization, id)?.folderId ?? null };
	}
	function add(id: string, at: string, activity: UsageRow["activity"], model: string, totals: ApiTotals) {
		const date = new Date(at);
		if (!Number.isFinite(date.getTime())) { skipped++; return; }
		const day = calendarDay(date);
		const rowKey = JSON.stringify([day, id, activity, model]);
		if (!(model in models)) models[model] = apiRate(model);
		const row = rows.get(rowKey);
		if (row) addApiTotals(row, totals);
		else rows.set(rowKey, { day, source: id, activity, model, ...totals });
	}
	for await (const chat of readSavedChatsForEvidence(32 * 1024 * 1024, signal)) {
		if (!chat) { skipped++; continue; }
		source(chat.id, chat.title, true);
		for (const turn of chat.turns ?? []) add(chat.id, turn.at, "Chat", turn.model, estimateCalls(turn.model, turn.steps));
		for (const stage of graphUsage(chat.extractions)) add(chat.id, stage.at, "Knowledge graph", stage.model, stage.totals);
	}
	for (const notes of stores.graphStore.readSources()) {
		if (!notes.extractions?.length) continue;
		source(notes.id, placementOf(organization, notes.id)?.name ?? sourceFileLabel(notes.filePath), false);
		for (const stage of graphUsage(notes.extractions)) add(notes.id, stage.at, "Knowledge graph", stage.model, stage.totals);
	}
	for (const job of savedJobsForUsage()) {
		signal.throwIfAborted();
		if (!job) { skipped++; continue; }
		if (!sources[job.chatId]) source(job.chatId, "Unavailable session", false);
		add(job.chatId, job.createdAt, "Background jobs", job.usage?.model ?? "Unknown", estimateJob(job));
	}
	try {
		for (const { chat, calls = [] } of Object.values(learningStore.readSecond())) for (const call of calls) {
			if (!sources[chat]) source(chat, "Unavailable session", false);
			add(chat, new Date(call.at).toISOString(), "Background jobs", call.model, estimateCalls(call.model, [call]));
		}
	} catch { skipped++; }
	const folders = organization.folders.map(({ id, name, parentId }) => ({ id, name, parentId }));
	const report: UsageReport = { today, sources, models, rows: [...rows.values()], skipped, folders };
	cache.key = key;
	cache.value = report;
	return report;
}
