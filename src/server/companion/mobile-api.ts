import { sessionReport } from "../session-target.ts";
import { readGoals, changeGoals } from "../performance.ts";
import { changeLearning, learningActions } from "../learning.ts";
import { isCourseHistory } from "../../core/contracts/research-course.ts";
import { browseSources, createWithSources, folderSources, uploadSource } from "../lesson-sources.ts";
import { createHash } from "node:crypto";
import { todayHistory, studySelection } from "../study.ts";
import { getPluginHost } from "../plugins.ts";
import { isPluginHostError } from "../plugin-host.ts";
import { getGraph } from "../../core/graph.ts";
import { chainMembersBySource, chainsForSelection } from "../../core/chains.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import { turnFailure } from "../turn-runs.ts";
import { stores } from "../stores.ts";
import { titleFromPrompt } from "../../core/contracts.ts";
import { handleChatInput } from "../chat-handler.ts";
import { reasoningLibrary, startReasoning } from "../spaced-reasoning.ts";
import { startNext } from "../next-step.ts";
import { mobileAuthorized } from "./access.ts";
import { mobileJson, mobileError } from "./mobile-pairing.ts";
import { mobileSession, mobileInput, revision, type MobileRequest } from "./mobile-session.ts";
import { companionStore } from "../../store/companion.ts";
import { reasoningTarget } from "../../core/spaced-reasoning.ts";
import { CLAUDE_CODE_PROVIDER, ClaudeCodeError } from "../../agent/claude-code/constants.ts";
import { dismissAppends, failedResponseAtEnd, unansweredInput } from "../../core/input-events.ts";
import { answerPages } from "../../core/set-aside.ts";
import { emit } from "../../core/events.ts";
import { compactionInFlight } from "../compaction.ts";
import { settleSentPages } from "../notebook-sent.ts";
import { projectNativePoseMessages } from "../antigravity-pose.ts";
import { buildSessionTree, flattenSessionTree, folderLabels } from "../../core/session-folders.ts";
import { placementOf, type SourceOrganization } from "../../core/source-organization.ts";
import { sessionFolders, sourceDirectory, SourceOrganizationInputError } from "../source-organization.ts";
import { deleteResearchCourse, researchGet, researchPost, researchPaper } from "../research-courses.ts";
import { CourseError } from "../../store/research-courses.ts";
import { deleteIdleSessions } from "../chats.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_VERIFICATION_ERROR } from "../../core/contracts/antigravity.ts";
import { parseTutorChoice, refreshTutorCatalog, tutorCatalog, tutorSelection } from "./mobile-models.ts";
import { mobileSpeech } from "./mobile-speech.ts";
import { deepgramToken, liveDictationUrl } from "../deepgram-token.ts";
import { chooseSessionLanguage, keepSessionLanguage, sessionLanguage } from "../session-language.ts";
import { isDictationLanguage, isSpokenLanguage } from "../../core/dictation.ts";
import { changelog } from "../../core/changelog.ts";
import { getChatFileKey } from "../../store/chats.ts";
import { globalCache } from "../../store/fs-cache.ts";

function cachedMobileSession(chat: Parameters<typeof mobileSession>[0], canCache: boolean) {
	if (!canCache) return mobileSession(chat);
	const fileKey = getChatFileKey(chat.id);
	if (fileKey === null) return mobileSession(chat);
	const cache = globalCache<Map<string, { sig: string; value: ReturnType<typeof mobileSession> }>>("mobile-session", () => new Map());
	const sig = `${fileKey}|${revision(chat)}|${chat.title}`;
	const hit = cache.get(chat.id);
	if (hit && hit.sig === sig) return hit.value;
	const value = mobileSession(chat);
	if (cache.size > 64) cache.clear();
	cache.set(chat.id, { sig, value });
	return value;
}

function lesson(id: unknown) {
	return typeof id === "string" && /^[\w-]{1,128}$/.test(id) ? stores.chatStore.getChat(id) : null;
}

function canPickAntigravity(id: unknown) {
	const chat = lesson(id);
	return !!chat && !chat.course;
}

export async function mobileGet(req: Request) {
	if (!mobileAuthorized(req.headers, companionStore.readConfig())) return mobileError("Pair your device again.", 403);
	const params = new URL(req.url).searchParams;
	if (params.get("view") === "models") {
		const id = params.get("id");
		await refreshTutorCatalog(id === null || canPickAntigravity(id));
		const chat = lesson(id);
		if (params.has("id") && !chat) return mobileError("Lesson not found.", 404);
		if (isCourseHistory(chat?.course)) return mobileError("Course history is read-only.", 409);
		return mobileJson(tutorCatalog(chat ?? undefined));
	}
	if (params.get("view") === "courses") return researchGet(params, params.get("courseId") ?? undefined);
	if (params.get("view") === "passage") {
		params.set("view", "text");
		return researchPaper(params.get("courseId") ?? "", params.get("paperId") ?? "", params);
	}
	if (params.get("view") === "goals") return readGoals();
	if (params.get("view") === "changelog") return mobileJson({ versions: changelog });
	if (params.get("view") === "readiness") return sessionReport(params.get("id"), undefined, "readiness");
	if (params.get("view") === "session-progress") return sessionReport(params.get("id"));
	if (params.get("view") === "study") return mobileJson(await todayHistory());
	if (!params.has("id")) {
		// Incompatible graph data must not prevent opening existing lessons.
		let library;
		try { library = reasoningLibrary(); }
		catch (error) { console.error("Spaced reasoning unavailable", error); }
		const chats = library?.chats ?? stores.chatStore.listChats();
		let organization: SourceOrganization | undefined;
		try { organization = stores.sourceOrganizationStore.read(); }
		catch { console.error("Session folders unavailable"); }
		// Share the sidebar's ordering, including empty folders. Never send
		// source entries, import paths or non-session placements to the device.
		const labels = new Map(organization && folderLabels(organization).map(f => [f.id, f]));
		const folders = organization && flattenSessionTree(buildSessionTree(chats, organization, { query: "" }), () => true)
			.flatMap(row => row.type === "folder" ? [labels.get(row.folder.id)!] : []);
		return mobileJson({ lessonSources: true, reasoning: library?.status, folders, lessons: chats.map(({ id, title, kind, course, updatedAt, pendingQuestion, pendingProblem }) =>
			({ id, title, kind, courseId: course?.courseId, updatedAt, pending: pendingQuestion || pendingProblem, busy: isTurnRunning(id),
				folderId: organization && placementOf(organization, id)?.folderId })) });
	}
	const chat = lesson(params.get("id"));
	if (!chat) return mobileError("Lesson not found.", 404);
	const busy = isTurnRunning(chat.id);
	// Provider errors survive restarts in the transcript. Hide the previous
	// failure while a retry is running, and never send raw diagnostics to mobile.
	const failure = busy ? undefined : failedResponseAtEnd(chat.messages);
	const owed = busy || chat.course ? undefined : unansweredInput(chat.messages);
	const failed = Boolean(failure || turnFailure(chat.id) || owed);
	const failureReason = failure?.provider === CLAUDE_CODE_PROVIDER && failure.errorMessage === ClaudeCodeError.NotSignedIn
		? "claude-sign-in"
		: failure?.provider === ANTIGRAVITY_PROVIDER && failure.errorMessage === ANTIGRAVITY_VERIFICATION_ERROR
			? "antigravity-verification" : undefined;
	// Title and location changes must refresh chrome without invalidating a
	// quiz submission, clearing drafts or changing the activity timestamp.
	let folder;
	try {
		const state = stores.sourceOrganizationStore.read();
		const id = placementOf(state, chat.id)?.folderId;
		folder = id ? folderLabels(state).find(f => f.id === id) : null;
	} catch { /* A damaged graph must not block reading a lesson. */ }
	const selection = tutorSelection(chat);
	// How many notebook pages an answer would take along, also after a restart.
	let pages = 0;
	try {
		// An answer saved just before a crash may still have to mark its pages.
		if (!busy) settleSentPages(chat.id, chat.messages);
		pages = busy ? 0 : new Set(answerPages(chat.messages, stores.notebookStore.read(chat.id)).map(a => a.pageId)).size;
	} catch { /* The answer itself reports a notebook that can't be read. */ }
	const liveDictation = Boolean(liveDictationUrl());
	const dictationLanguage = sessionLanguage(chat);
	const metadata = createHash("sha256").update(JSON.stringify([chat.title, folder, selection.modelVersion, pages, liveDictation, dictationLanguage])).digest("hex");
	if ((!params.has("metadata") || params.get("metadata") === metadata) &&
		params.get("revision") === revision(chat) && params.get("busy") === String(busy) && params.get("failed") === String(failed)) {
		return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
	}
	// A live settlement error can add a synthetic display-only message.
	// Polling and writes always use the durable record's revision.
	const projectedMessages = projectNativePoseMessages(chat);
	const session = cachedMobileSession({ ...chat, messages: projectedMessages }, projectedMessages === chat.messages);
	return mobileJson({ ...session, ...selection, lessonSources: chat.lessonSources, course: chat.course, revision: revision(chat), busy, failed, canRetry: !!owed, pages, liveDictation, dictationLanguage, failureReason, metadata, folder });
}

type CardLibrary = {
	batch?: { id: string; kind: string; status: string; completed: number; total: number; added: number;
		name?: string; deckId?: string; error?: string } | null;
	decks: { id: string; name: string; due: number; propositionIds: string[] }[];
	propositions: { id: string; name: string; version: number; archived: boolean;
		cues: { id: string; question: string; answer: string; deleted?: boolean }[] }[];
};

export function mobileDecks(state: CardLibrary) {
	const cards = new Map(state.propositions.filter(p => !p.archived).map(p => [p.id, p]));
	const batch = state.batch;
	return { batch: batch && {
		id: batch.id, kind: batch.kind, status: batch.status, name: batch.name, deckId: batch.deckId,
		completed: batch.completed, total: batch.total, added: batch.added, hasError: Boolean(batch.error),
	}, decks: state.decks.map(({ id, name, due, propositionIds }) => ({
		id, name, due, cards: propositionIds.flatMap(pid => {
			const p = cards.get(pid);
			return p?.cues.filter(c => !c.deleted).map(c => ({ id: c.id, question: c.question, answer: c.answer,
				name: p.name, propositionId: p.id, version: p.version })) ?? [];
		}),
	})) };
}

type CardPreview = { id: string; estimatedTokens: number; propositionCount?: number; name?: string }
	| { existingSourceId: string; name: string; deckId?: string };

function cardPreview(result: CardPreview, notices: string[] = []) {
	if ("existingSourceId" in result) return mobileJson({ existing: true, name: result.name, deckId: result.deckId });
	const { id, estimatedTokens, propositionCount, name } = result;
	return mobileJson({ id, estimatedTokens, propositionCount, name, notices });
}

async function previewCardFile(request: Request) {
	try {
		const host = await getPluginHost();
		const { name, markdown, notices } = await host.convertDocument("flashcards", request);
		const result = await host.call("flashcards", "preflight-file", { name, markdown }) as CardPreview;
		return cardPreview(result, notices);
	} catch (error) {
		if (isPluginHostError(error) && [400, 413].includes(error.status)) return mobileError(error.message, error.status);
		return mobileError("Couldn’t prepare this file. Check Flashcards and the selected model in the desktop app, then try again.", 409);
	}
}

async function cards(body: MobileRequest) {
	try {
		const host = await getPluginHost();
		const read = (key: string, limit = 200) => {
			const value = body[key];
			if (typeof value !== "string" || !value.trim() || value.length > limit) throw Error();
			return value.trim();
		};
		if (body.action === "card-sources") {
			const { nodes, chains } = getGraph(stores.graphStore);
			const byId = new Map(nodes.map(node => [node.id, node]));
			const members = chainMembersBySource(chainsForSelection(nodes, chains), byId), folders = sessionFolders();
			const sessions = stores.chatStore.listChats().flatMap(({ id, title, kind }) => {
				const ids = members.get(id);
				return kind !== "practice" && ids ? [{ id, title, folder: folders.get(id), conceptIds: [...ids] }] : [];
			});
			return mobileJson({ nodes: nodes.map(({ id, name, statement }) => ({ id, name, statement })), sessions });
		}
		if (body.action === "preflight-cards") {
			const ids = body.propositionIds;
			if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
				ids.some(id => typeof id !== "string" || !id.trim())) return mobileError("Select learned material.");
			const live = new Set(getGraph(stores.graphStore).nodes.map(node => node.id));
			if (ids.some(id => !live.has(id))) return mobileError("The selection changed. Reopen the picker.", 409);
			return cardPreview(await host.call("flashcards", "preflight", { propositionIds: ids }) as CardPreview);
		}
		if (body.action === "retry-card-file") {
			return cardPreview(await host.call("flashcards", "preflight-file-retry", { batchId: read("batchId") }) as CardPreview);
		}
		if (body.action === "start-generation") {
			const state = await host.call("flashcards", "start-generation", {
				preflightId: read("preflightId"), requestId: "ios-" + read("requestId", 64),
			}) as CardLibrary;
			return mobileJson(mobileDecks(state));
		}
		if (body.action === "cancel-generation") {
			const batchId = read("batchId");
			const state = await host.call("flashcards", "get-state", {}) as CardLibrary;
			if (state.batch?.id !== batchId || state.batch.status !== "running") return mobileJson(mobileDecks(state));
			return mobileJson(mobileDecks(await host.call("flashcards", "cancel-generation", { batchId }) as CardLibrary));
		}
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
	} catch {
		if (body.action === "start-generation") return mobileError("Couldn’t start generation. Refresh Cards and preview your selection again.", 409);
		if (body.action === "preflight-cards" || body.action === "retry-card-file")
			return mobileError("Check the selected model in Flashcards in the desktop app and finish any current generation first.", 409);
		return mobileError("Check Flashcards in the desktop app and refresh the deck before trying again.", 409);
	}
}

export function mobileReviewScope(deckId: unknown) {
	if (deckId === undefined) return {};
	if (typeof deckId !== "string" || !deckId || deckId.length > 200) throw Error("Invalid deck");
	return { deckIds: [deckId] };
}

async function review(body: MobileRequest) {
	try {
		const host = await getPluginHost();
		if (body.action === "next-review") {
			const scope = mobileReviewScope(body.deckId);
			return mobileJson(await host.call("flashcards", "next-review", body.sessionId === undefined ? scope : { ...scope, sessionId: body.sessionId }));
		}
		const ticketId = body.ticketId;
		if (typeof ticketId !== "string" || !/^[a-f0-9-]{36}$/i.test(ticketId)) return mobileError("Invalid card.");
		if (body.action === "grade-review") {
			if (typeof body.response !== "string" || !body.response.trim() || body.response.length > 8000 ||
				typeof body.sessionId !== "string" || !/^[a-f0-9-]{36}$/i.test(body.sessionId)) return mobileError("Invalid answer.");
			return mobileJson(await host.call("flashcards", "grade-review", { ticketId, response: body.response, sessionId: body.sessionId }));
		}
		if (body.action === "speak-review" && (body.part === "question" || body.part === "feedback")) {
			return mobileJson(await host.call("flashcards", "speak-review", { ticketId, part: body.part }));
		}
		if (body.action === "reveal-review") return mobileJson(await host.call("flashcards", "reveal-review", { ticketId }));
		if (body.action === "explain-review") return mobileJson(await host.call("flashcards", "explain-review", { ticketId }));
		if (body.action === "rate-review" && [1, 2, 3, 4].includes(Number(body.rating))) {
			return mobileJson(await host.call("flashcards", "rate-review", { ticketId, rating: body.rating, requestId: "ios-" + ticketId }));
		}
		return mobileError("Invalid rating.");
	} catch {
		if (body.action === "grade-review") return mobileError("Couldn’t grade this answer. Try again or refresh the card. Check the Flashcards model on the Mac.", 409);
		if (body.action === "speak-review") return mobileError("Audio unavailable. Check Read aloud on the Mac.", 409);
		return mobileError(body.action === "next-review" ? "Check that Flashcards is enabled on the desktop." : "This card changed or expired. Refresh your review.", 409);
	}
}

// A paired device can organize lessons, never operate on imported sources
// or invoke a folder deletion. Check only the field being edited so a tutor
// response, or a concurrent change to another field, cannot invalidate it.
function organize(body: MobileRequest) {
	const stale = () => mobileError("This changed on another device. Close and reopen the editor.", 409);
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (body.action !== "move-session" && !name) return mobileError("Enter a name.");
	try {
		if (body.action === "create-folder") {
			const { createdFolderId } = sourceDirectory.change({ action: "create-folder", name, parentId: body.parentId });
			return mobileJson({ ok: true, createdFolderId });
		}
		if (body.action === "rename-folder") {
			const folder = stores.sourceOrganizationStore.read().folders.find(f => f.id === body.id);
			if (!folder || folder.name !== body.previous) return stale();
			sourceDirectory.change({ action: "rename-folder", id: folder.id, name });
		} else {
			const chat = lesson(body.id);
			if (!chat) return mobileError("Lesson not found.", 404);
			if (isCourseHistory(chat.course)) return mobileError("Course history is read-only.", 409);
			if (body.action === "rename-session") {
				if (chat.title !== body.previous) return stale();
				stores.chatStore.renameChat(chat.id, name);
			} else if (body.action === "move-session") {
				const current = placementOf(stores.sourceOrganizationStore.read(), chat.id)?.folderId ?? null;
				if (current !== body.previous) return stale();
				sourceDirectory.change({ action: "move", kind: "source", id: chat.id, parentId: body.parentId });
			} else return mobileError("Invalid action.");
		}
		return mobileJson({ ok: true });
	} catch (error) {
		return error instanceof SourceOrganizationInputError ? mobileError(error.message, 409)
			: mobileError("Couldn’t save. Check the library in the desktop app.", 500);
	}
}

function remove(body: MobileRequest) {
	try {
		if (body.action === "delete-course") {
			if (typeof body.courseId !== "string") return mobileError("Select a course and its current version.");
			deleteResearchCourse(body.courseId, body.revision, body.mode);
		} else {
			const chat = lesson(body.id);
			if (!chat || chat.id !== body.id) return mobileError("Lesson not found.", 404);
			if (typeof body.title !== "string" || typeof body.updatedAt !== "string") return mobileError("Select the current session.");
			if (chat.title !== body.title || chat.updatedAt !== body.updatedAt) {
				return mobileError("This session changed. Refresh the library and try again.", 409);
			}
			const result = deleteIdleSessions({ chatId: chat.id });
			if ("error" in result) return mobileError(result.error, result.status);
		}
		return mobileJson({ ok: true });
	} catch (error) {
		if (error instanceof CourseError) return mobileError(error.message, error.status);
		console.error("Mobile deletion failed", error);
		return mobileError("Couldn’t finish deleting. Check the desktop app and try again.", 500);
	}
}

/** One recording's way to Deepgram: a token that soon expires, never the key.
 * The app sends the language it shows, so a tap on the switch right before
 * the microphone counts. An older app names neither session nor language. */
async function dictate(body: MobileRequest) {
	const chat = lesson(body.id);
	if (body.id !== undefined && !chat) return mobileError("Lesson not found.", 404);
	if (body.language !== undefined && !isDictationLanguage(body.language)) return mobileError("Unsupported dictation language.");
	const language = body.language ?? (chat ? sessionLanguage(chat) : undefined);
	const url = liveDictationUrl(language);
	if (!url) return mobileError("Deepgram is no longer chosen for dictation. Try again.", 409);
	const grant = await deepgramToken();
	if (!("token" in grant)) return mobileError(grant.message, grant.status);
	if (chat && language) keepSessionLanguage(chat.id, language);
	return mobileJson({ token: grant.token, url });
}

function chooseLanguage(body: MobileRequest) {
	const chat = lesson(body.id);
	if (!chat) return mobileError("Lesson not found.", 404);
	if (!isSpokenLanguage(body.language)) return mobileError("Choose German or English.");
	if (isCourseHistory(chat.course)) return mobileError("Course history is read-only.", 409);
	chooseSessionLanguage(chat.id, body.language);
	return mobileJson({ ok: true });
}

export async function mobilePost(req: Request) {
	if (!mobileAuthorized(req.headers, companionStore.readConfig())) return mobileError("Pair your device again.", 403);
	if (/^multipart\/form-data\s*(;|$)/i.test(req.headers.get("content-type") ?? "")) {
		return new URL(req.url).searchParams.get("upload") === "lesson" ? uploadSource(req) : previewCardFile(req);
	}
	const body: MobileRequest | null = await req.json().catch(() => null);
	if (!body || typeof body.action !== "string") return mobileError("Invalid request.");
	if (body.action === "delete-session" || body.action === "delete-course") return remove(body);
	if (body.action === "browse-sources") return browseSources(body);
	if (body.action === "folder-sources" || body.action === "save-folder-sources") return folderSources(body);
	if (body.action === "set-target-date" || body.action === "set-teaching" || body.action === "set-paused") return sessionReport(body.id, body);
	if (learningActions.includes(body.action)) return changeLearning(body);
	if (body.action === "goals") return changeGoals(body.request);
	if (body.action === "research") {
		if (body.courseId !== undefined && (typeof body.courseId !== "string" || !body.courseId)) return mobileError("Invalid course.");
		return researchPost(body.request, body.courseId);
	}
	if (body.action === "dictate") return dictate(body);
	if (body.action === "set-dictation-language") return chooseLanguage(body);
	if (["rename-session", "move-session", "create-folder", "rename-folder"].includes(body.action)) return organize(body);
	if (body.action === "start-reasoning" || body.action === "defer-reasoning") {
		const result = await startReasoning(body.token, undefined, body.action === "defer-reasoning");
		return mobileJson(result, result.status ?? 200);
	}
	if (body.action === "start-next") {
		const result = await startNext(body);
		return mobileJson(result, "error" in result ? result.status : 200);
	}
	if (["card-library", "create-deck", "create-card", "edit-card", "card-sources", "preflight-cards",
		"retry-card-file", "start-generation", "cancel-generation"].includes(body.action)) return cards(body);
	if (["next-review", "reveal-review", "rate-review", "explain-review", "grade-review", "speak-review"].includes(body.action)) return review(body);
	// Complete asynchronous provider discovery before reading the session for
	// an edit. Check liveness and the previous selection immediately before saving.
	if (body.action === "set-tutor-model" || (body.action === "create" && body.tutorModel !== undefined)) {
		const choice = body.tutorModel as { provider?: unknown } | null;
		await refreshTutorCatalog(choice?.provider === ANTIGRAVITY_PROVIDER && (body.action === "create" || canPickAntigravity(body.id)));
	}
	if (body.action === "create") {
		if (body.kind !== "teach" && body.kind !== "practice") return mobileError("Choose a session type.");
		if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200) return mobileError("Enter a title.");
		const strong = stores.settingsStore.readSettings()?.models?.strong;
		const choice = body.tutorModel === undefined ? undefined : parseTutorChoice(body.tutorModel);
		if (choice instanceof Response) return choice;
		const selection = body.concepts === undefined ? undefined : studySelection(body.concepts, body.kind === "practice");
		if (body.concepts !== undefined && !selection) return mobileError("Refresh the knowledge graph.", 409);
		// Practice asks for a title, so a typed one stays. The app's own
		// suggestion and a lesson's opening message are only stand-ins.
		const practice = body.kind === "practice";
		const chat = await createWithSources(titleFromPrompt(body.title), practice ? "practice" : undefined, body, practice && body.named !== false);
		if (chat instanceof Response) return chat;
		if (selection) stores.chatStore.saveMessages(chat.id, [selection]);
		if (choice) stores.chatStore.saveSettings(chat.id, choice);
		else if (strong?.model) stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
		});
		return mobileJson({ id: chat.id, skippedSources: chat.skippedSources });
	}
	const chat = lesson(body.id);
	if (!chat) return mobileError("Lesson not found.", 404);
	if (body.action === "listen") return mobileSpeech(chat, body.speechKey, req.signal);
	if (isCourseHistory(chat.course)) return mobileError("Course history is read-only.", 409);
	if (isTurnRunning(chat.id)) return mobileError("The tutor is responding.", 409);
	if ((body.action === "set-tutor-model" || body.modelVersion !== undefined) && body.modelVersion !== tutorSelection(chat).modelVersion)
		return mobileError("The tutor model changed on another device. Check the current model and try again.", 409);
	if (body.action === "set-tutor-model") {
		if (compactionInFlight(chat.id)) return mobileError("Wait for the lesson summary to finish.", 409);
		const settings = parseTutorChoice(body.tutorModel, chat);
		if (settings instanceof Response) return settings;
		stores.chatStore.saveSettings(chat.id, settings);
		emit("record-changed", { chatId: chat.id, modelChanged: true });
		return mobileJson({ ok: true });
	}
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
	const refusal = response.ok ? undefined : await response.clone().json().catch(() => undefined) as { error?: string; kept?: boolean } | undefined;
	if (refusal?.kept && refusal.error) return mobileError(refusal.error, response.status);
	if (!response.ok) return mobileError("Could not start this turn. Check the lesson and provider on the desktop.", response.status);
	await response.body?.cancel().catch(() => {});
	return mobileJson({ ok: true });
}
