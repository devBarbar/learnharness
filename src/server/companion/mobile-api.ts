import { getPluginHost } from "../plugins.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import { turnFailure } from "../turn-runs.ts";
import { stores } from "../stores.ts";
import { titleFromPrompt } from "../../core/contracts.ts";
import { handleChatInput } from "../chat-handler.ts";
import { mobileAuthorized } from "./access.ts";
import { mobileJson, mobileError } from "./mobile-pairing.ts";
import { mobileSession, mobileInput, revision, type MobileRequest } from "./mobile-session.ts";
import { companionStore } from "../../store/companion.ts";

function lesson(id: unknown) {
	return typeof id === "string" && /^[\w-]{1,128}$/.test(id) ? stores.chatStore.getChat(id) : null;
}

export async function mobileGet(req: Request) {
	if (!mobileAuthorized(req.headers, companionStore.readConfig())) return mobileError("Pair your device again.", 403);
	const params = new URL(req.url).searchParams;
	if (!params.has("id")) {
		return mobileJson({ lessons: stores.chatStore.listChats().map(({ id, title, kind, updatedAt, pendingQuestion, pendingProblem }) =>
			({ id, title, kind, updatedAt, pending: pendingQuestion || pendingProblem, busy: isTurnRunning(id) })) });
	}
	const chat = lesson(params.get("id"));
	if (!chat) return mobileError("Lesson not found.", 404);
	const busy = isTurnRunning(chat.id);
	const failed = Boolean(turnFailure(chat.id));
	if (params.get("revision") === revision(chat) && params.get("busy") === String(busy) && params.get("failed") === String(failed)) {
		return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
	}
	return mobileJson({ ...mobileSession(chat), busy, failed });
}

async function review(body: MobileRequest) {
	try {
		const host = await getPluginHost();
		if (body.action === "next-review") return mobileJson(await host.call("flashcards", "next-review", {}));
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
	if (["next-review", "reveal-review", "rate-review"].includes(body.action)) return review(body);
	if (body.action === "create") {
		if (body.kind !== "teach" && body.kind !== "practice") return mobileError("Choose a session type.");
		if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200) return mobileError("Enter a title.");
		const strong = stores.settingsStore.readSettings()?.models?.strong;
		const chat = stores.chatStore.createChat(titleFromPrompt(body.title), body.kind === "practice" ? "practice" : undefined);
		if (strong?.model) stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
		});
		return mobileJson({ id: chat.id });
	}
	const chat = lesson(body.id);
	if (!chat) return mobileError("Lesson not found.", 404);
	if (isTurnRunning(chat.id)) return mobileError("The tutor is responding.", 409);
	const input = mobileInput(chat, body);
	if (!input) return mobileError("The lesson changed or your answer is incomplete. Check the latest question.", 409);
	const response = await handleChatInput(chat.id, input);
	if (!response.ok) return mobileError("Could not start this turn. Check the lesson and provider on the desktop.", response.status);
	await response.body?.cancel().catch(() => {});
	return mobileJson({ ok: true });
}
