import { todayHistory, studySelection } from "../study.ts";
import { getPluginHost } from "../plugins.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import { turnFailure } from "../turn-runs.ts";
import { stores } from "../stores.ts";
import { titleFromPrompt } from "../../core/contracts.ts";
import { handleChatInput } from "../chat-handler.ts";
import { reasoningLibrary, startReasoning } from "../spaced-reasoning.ts";
import { mobileAuthorized } from "./access.ts";
import { mobileJson, mobileError } from "./mobile-pairing.ts";
import { mobileSession, mobileInput, revision, type MobileRequest } from "./mobile-session.ts";
import { companionStore } from "../../store/companion.ts";
import { reasoningTarget } from "../../core/spaced-reasoning.ts";
import { dismissAppends } from "../../core/input-events.ts";
import { emit } from "../../core/events.ts";
import { compactionInFlight } from "../compaction.ts";
import { projectNativePoseMessages } from "../antigravity-pose.ts";

function lesson(id: unknown) {
	return typeof id === "string" && /^[\w-]{1,128}$/.test(id) ? stores.chatStore.getChat(id) : null;
}

export async function mobileGet(req: Request) {
	if (!mobileAuthorized(req.headers, companionStore.readConfig())) return mobileError("Pair your device again.", 403);
	const params = new URL(req.url).searchParams;
	if (params.get("view") === "study") return mobileJson(await todayHistory());
	if (!params.has("id")) {
		// Incompatible graph data must not prevent opening existing lessons.
		let library;
		try { library = reasoningLibrary(); }
		catch (error) { console.error("Spaced reasoning unavailable", error); }
		const chats = library?.chats ?? stores.chatStore.listChats();
		return mobileJson({ reasoning: library?.status, lessons: chats.map(({ id, title, kind, updatedAt, pendingQuestion, pendingProblem }) =>
			({ id, title, kind, updatedAt, pending: pendingQuestion || pendingProblem, busy: isTurnRunning(id) })) });
	}
	const chat = lesson(params.get("id"));
	if (!chat) return mobileError("Lesson not found.", 404);
	const busy = isTurnRunning(chat.id);
	const failed = Boolean(turnFailure(chat.id));
	if (params.get("revision") === revision(chat) && params.get("busy") === String(busy) && params.get("failed") === String(failed)) {
		return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
	}
	// A live settlement error can add a synthetic display-only message.
	// Polling and writes always use the durable record's revision.
	return mobileJson({ ...mobileSession({ ...chat, messages: projectNativePoseMessages(chat) }), revision: revision(chat), busy, failed });
}

type CardLibrary = {
	decks: { id: string; name: string; due: number; propositionIds: string[] }[];
	propositions: { id: string; name: string; version: number; archived: boolean;
		cues: { id: string; question: string; answer: string; deleted?: boolean }[] }[];
};

// Project just the library. Provider settings, worker state, paths and
// generation controls never cross the mobile boundary.
export function mobileDecks(state: CardLibrary) {
	const cards = new Map(state.propositions.filter(p => !p.archived).map(p => [p.id, p]));
	return { decks: state.decks.map(({ id, name, due, propositionIds }) => ({
		id, name, due, cards: propositionIds.flatMap(pid => {
			const p = cards.get(pid);
			return p?.cues.filter(c => !c.deleted).map(c => ({ id: c.id, question: c.question, answer: c.answer,
				name: p.name, propositionId: p.id, version: p.version })) ?? [];
		}),
	})) };
}

async function cards(body: MobileRequest) {
	try {
		const host = await getPluginHost();
		const read = (key: string, limit = 200) => {
			const value = body[key];
			if (typeof value !== "string" || !value.trim() || value.length > limit) throw Error();
			return value.trim();
		};
		if (body.action === "create-deck") await host.call("flashcards", "create-deck", { name: read("name"), requestId: "ios-" + read("requestId", 64) });
		if (body.action === "create-card") await host.call("flashcards", "create-card", {
			name: read("name"), deckId: read("deckId"), requestId: "ios-" + read("requestId", 64),
			question: read("question", 16000), answer: read("answer", 16000),
		});
		if (body.action === "edit-card") {
			if (!Number.isSafeInteger(body.version)) return mobileError("Refresh this card.", 409);
			await host.call("flashcards", "save-cue", { propositionId: read("propositionId"), cueId: read("cueId"),
				version: body.version, question: read("question", 16000), answer: read("answer", 16000) });
		}
		return mobileJson(mobileDecks(await host.call("flashcards", "get-state", {}) as CardLibrary));
	} catch { return mobileError("Check Flashcards on Windows and refresh the deck before trying again.", 409); }
}

export function mobileReviewScope(deckId: unknown) {
	if (deckId === undefined) return {};
	if (typeof deckId !== "string" || !deckId || deckId.length > 200) throw Error("Invalid deck");
	return { deckIds: [deckId] };
}

async function review(body: MobileRequest) {
	try {
		const host = await getPluginHost();
		if (body.action === "next-review") return mobileJson(await host.call("flashcards", "next-review", mobileReviewScope(body.deckId)));
		const ticketId = body.ticketId;
		if (typeof ticketId !== "string" || !/^[a-f0-9-]{36}$/i.test(ticketId)) return mobileError("Invalid card.");
		if (body.action === "reveal-review") return mobileJson(await host.call("flashcards", "reveal-review", { ticketId }));
		if (body.action === "rate-review" && [1, 2, 3, 4].includes(Number(body.rating))) {
			return mobileJson(await host.call("flashcards", "rate-review", { ticketId, rating: body.rating, requestId: "ios-" + ticketId }));
		}
		return mobileError("Invalid rating.");
	} catch {
		return mobileError(body.action === "next-review" ? "Check that Flashcards is enabled on the desktop." : "This card changed or expired. Refresh your review.", 409);
	}
}

export async function mobilePost(req: Request) {
	const body: MobileRequest | null = await req.json().catch(() => null);
	if (!mobileAuthorized(req.headers, companionStore.readConfig())) return mobileError("Pair your device again.", 403);
	if (!body || typeof body.action !== "string") return mobileError("Invalid request.");
	if (body.action === "start-reasoning" || body.action === "defer-reasoning") {
		const result = await startReasoning(body.token, undefined, body.action === "defer-reasoning");
		return mobileJson(result, result.status ?? 200);
	}
	if (["card-library", "create-deck", "create-card", "edit-card"].includes(body.action)) return cards(body);
	if (["next-review", "reveal-review", "rate-review"].includes(body.action)) return review(body);
	if (body.action === "create") {
		if (body.kind !== "teach" && body.kind !== "practice") return mobileError("Choose a session type.");
		if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200) return mobileError("Enter a title.");
		const strong = stores.settingsStore.readSettings()?.models?.strong;
		const selection = body.concepts === undefined ? undefined : studySelection(body.concepts, body.kind === "practice");
		if (body.concepts !== undefined && !selection) return mobileError("Refresh the knowledge graph.", 409);
		const chat = stores.chatStore.createChat(titleFromPrompt(body.title), body.kind === "practice" ? "practice" : undefined);
		if (selection) stores.chatStore.saveMessages(chat.id, [selection]);
		if (strong?.model) stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
		});
		return mobileJson({ id: chat.id });
	}
	const chat = lesson(body.id);
	if (!chat) return mobileError("Lesson not found.", 404);
	if (isTurnRunning(chat.id)) return mobileError("The tutor is responding.", 409);
	if (body.action === "skip-reasoning") {
		if (!reasoningTarget(chat.messages) || projectNativePoseMessages(chat) !== chat.messages || typeof body.target !== "string" ||
			body.revision !== revision(chat) || compactionInFlight(chat.id)) return mobileError("Refresh this review.", 409);
		let appends;
		try {
			appends = dismissAppends(chat, { type: "dismiss-problem", problemCallId: body.target });
		} catch { return mobileError("Refresh this review.", 409); }
		stores.chatStore.saveMessages(chat.id, [...chat.messages, ...appends]);
		emit("record-changed", { chatId: chat.id });
		return mobileJson({ ok: true });
	}
	const input = mobileInput(chat, body);
	if (!input) return mobileError("The lesson changed or your answer is incomplete. Check the latest question.", 409);
	const response = await handleChatInput(chat.id, input);
	if (!response.ok) return mobileError("Could not start this turn. Check the lesson and provider on the desktop.", response.status);
	await response.body?.cancel().catch(() => {});
	return mobileJson({ ok: true });
}
