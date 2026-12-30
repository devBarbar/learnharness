import { createHash } from "node:crypto";
import { activeProblemOf } from "../core/native-messages.ts";
import { getGraph } from "../core/graph.ts";
import { reasoningAttempt, reasoningKey, reasoningMarker, reasoningQueue, reasoningTarget, reviewFocus, reviewDate, reviewDay, type ReasoningAttempt, type ReasoningStatus } from "../core/spaced-reasoning.ts";
import { emit } from "../core/events.ts";
import { compactionInFlight } from "./compaction.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { studyEvidence, checkFocus } from "./study.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { handleChatInput } from "./chat-handler.ts";
import { chatsSignature } from "../store/chats.ts";
import { graphFilesSignature } from "../store/graph.ts";
import { globalCache } from "../store/fs-cache.ts";

// Separate Next route bundles share the gap between a synchronous reservation
// and the chat handler taking ownership of its turn.
const host = globalThis as typeof globalThis & { __lhReviewStarts?: Set<string> };
const starting = host.__lhReviewStarts ??= new Set<string>();

interface ReasoningBase {
	chats: ReturnType<typeof stores.chatStore.listChats>;
	nodes: Map<string, ReturnType<typeof getGraph>["nodes"][number]>;
	first: ReturnType<typeof reasoningQueue>["first"];
	past: ReasoningAttempt[];
	due: number;
	fresh: number;
	nextDue: number | undefined;
	attempts: ReasoningAttempt[];
}

/** Rebuild from live provenance and saved practice, in the same pass as the
 * mobile library. Never give a mobile caller graph contents or target ids. */
export function reasoningLibrary() {
	const now = Date.now();
	const key = `${reviewDay(now)}##${chatsSignature()}##${graphFilesSignature()}`;
	const cache = globalCache<{ key?: string; value?: ReasoningBase }>("reasoning-library", () => ({}));
	let base: ReasoningBase;
	if (cache.key === key && cache.value) {
		base = cache.value;
	} else {
		const attempts: ReasoningAttempt[] = [];
		const chats = stores.chatStore.listChats(record => {
			if (record.kind === "practice") {
				const messages = projectNativePoseMessages(record);
				const attempt = reasoningAttempt(record.id, messages, record.sideChats);
				if (attempt) attempts.push(attempt);
				return messages;
			}
			return record.messages;
		});
		const teaching = new Set(chats.filter(c => c.kind === "teach" && !c.paused).map(c => c.id));
		// A repeated assertion may have a different raw id. Use the same first
		// assertion identity and union of provenance as the lesson graph.
		const assertions = stores.graphStore.readChains();
		const graph = getGraph({ readNodes: () => stores.graphStore.readNodes(), readChains: () => assertions });
		// If a chain was imported before it was taught, its first teaching
		// assertion starts the clock. Keep the graph's canonical id.
		const firstTaught = new Map<string, string>();
		for (const c of assertions) {
			if (!c.provenance.some(p => teaching.has(p.chatId))) continue;
			const k = reasoningKey(c);
			if (!firstTaught.has(k)) firstTaught.set(k, c.createdAt);
		}
		const chains = graph.chains.map(c => {
			const taught = firstTaught.get(reasoningKey(c));
			return taught && taught !== c.createdAt ? { ...c, createdAt: taught } : c;
		});
		const nodes = new Map(graph.nodes.map(node => [node.id, node]));
		const { first, history, due, fresh, nextDue } = reasoningQueue(chains, nodes, teaching, attempts, now);
		const past = first ? history.get(reasoningKey(first.chain)) ?? [] : [];
		base = { chats, nodes, first, past, due, fresh, nextDue, attempts };
		cache.key = key;
		cache.value = base;
	}
	const { chats, nodes, first, past, due, fresh, nextDue, attempts } = base;
	const canDefer = !!first?.active && !past.at(-1)?.statement && !starting.has(first.active) &&
		!isTurnRunning(first.active) && !compactionInFlight(first.active);
	const token = first && createHash("sha256").update(JSON.stringify([
		reasoningKey(first.chain), past.at(-1)?.id, !!first.active, canDefer,
	])).digest("hex");
	const status: ReasoningStatus = { due, fresh, nextDue, nextDate: nextDue === undefined ? undefined : reviewDate(nextDue), resume: !!first?.active, canDefer, token };
	return { chats, nodes, first, past, status, attempts };
}

// Selection and reservation are synchronous on the single desktop host.
// The session itself is the durable reservation. Reopening an active problem
// must never send a second prompt or auto-submit a pending answer.
export async function startReasoning(token: unknown, run = handleChatInput, defer = false) {
	try {
		return await openReview(token, run, defer);
	} catch (error) {
		console.error("Could not open spaced reasoning", error);
		return { status: 500, error: "Couldn’t open this review. Check the desktop storage and try again." };
	}
}

async function openReview(token: unknown, run: typeof handleChatInput, defer: boolean) {
	const { status, first, past, nodes, attempts } = reasoningLibrary();
	if (!first || token !== status.token) return { error: "The review queue changed. Refresh and try again.", status: 409 };
	let id = first.active;
	if (defer) {
		const record = id && status.canDefer ? stores.chatStore.getChat(id) : null;
		const target = record && reasoningTarget(record.messages);
		if (!record || !target || activeProblemOf(record.messages, true)) return { error: "Refresh this review.", status: 409 };
		const firstMsg = record.messages[0];
		const nextMessages = firstMsg?.role === "custom"
			? [{ ...firstMsg, details: { ...(firstMsg.details as Record<string, unknown>), reasoning: { ...target, deferredAt: Date.now() } } }, ...record.messages.slice(1)]
			: record.messages;
		stores.chatStore.saveMessages(record.id, nextMessages);
		emit("record-changed", { chatId: record.id });
		return { id: record.id };
	}
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	if (!id) {
		if (!strong?.model) return { error: "Set up your tutor model on the desktop first.", status: 503 };
		const previous = past.flatMap(a => a.statement ? [a.statement.slice(0, 1200)] : []).slice(-3);
		const lastDate = past.findLast(a => a.result && a.result.outcome !== "skipped")?.result?.at ?? 0;
		const focus = checkFocus(studyEvidence().events, first.chain.conclusion, lastDate, reviewFocus(past));
		const marker = reasoningMarker(first.chain, nodes, previous, focus);
		const today = reviewDay(marker.timestamp);
		const number = attempts.filter(a => reviewDay(a.started) === today).length + 1;
		const chat = stores.chatStore.createChat(`Spaced reasoning · ${new Date(today).toLocaleDateString()} · #${number}`, "practice");
		id = chat.id;
		try {
			stores.chatStore.saveMessages(id, [marker]);
		} catch (error) {
			// Only the just-created, empty shell can be removed here.
			if (stores.chatStore.getChat(id)?.messages.length === 0) stores.chatStore.deleteChat(id);
			throw error;
		}
	}
	const record = stores.chatStore.getChat(id);
	if (!record) return { error: "Review no longer available.", status: 409 };
	if (!starting.has(id) && !isTurnRunning(id) && !activeProblemOf(projectNativePoseMessages(record))) {
		// Generation may have failed before any problem was posed. Allow
		// repair by selecting a different default tutor on the desktop.
		if (strong?.model) stores.chatStore.saveSettings(id, {
			...record.settings,
			model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
		});
		starting.add(id);
		try {
			const response = await run(id, { type: "text", text: "Start my spaced reasoning problem." });
			if (!response.ok && !isTurnRunning(id)) {
				const saved = stores.chatStore.getChat(id);
				if (!first.active && saved?.messages.length === 1 && saved.messages[0]?.id === record.messages[0]?.id) {
					stores.chatStore.deleteChat(id);
				}
				return { error: "Couldn’t start the review. Check the tutor and model on the desktop, then retry.", status: response.status };
			}
			await response.body?.cancel().catch(() => {});
		} finally {
			starting.delete(id);
		}
	}
	return { id };
}
