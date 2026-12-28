/**
 * The iPad companion's HTTP handlers (framework-free Request → Response;
 * the app/api/companion routes are one-line wrappers). Access is decided
 * by proxy.ts before any of these run; here a REMOTE caller is further
 * confined to desktop focus (Safari) or a paired app's explicit lesson.
 */

import {
	changedPageAttachments,
	isChapterTarget,
	isGridPicture,
	isNotebookFileName,
	isNotebookPageId,
	isNotebookPartIndex,
	type NotebookAttachment,
	type NotebookPage,
} from "../../core/contracts/notebook.ts";
import { emit } from "../../core/events.ts";
import { activeProblemOf, danglingQuestionOf } from "../../core/native-messages.ts";
import { toolQuestionKind } from "../../core/pending.ts";
import { buildAnswer, parseOptionsIfString, questionDataFromCall, type QuizToolInput } from "../../core/question-core.ts";
import { NotebookStoreError, type SaveSheetPart, type SaveSheetPicture } from "../../store/notebooks.ts";
import { handleChatInput } from "../chat-handler.ts";
import { settleSentPages } from "../notebook-sent.ts";
import { stores } from "../stores.ts";
import { isTurnRunning } from "../turn-liveness.ts";
import { isRemoteRequest, mobileNotebookLesson } from "./access.ts";
import { companionStore } from "../../store/companion.ts";
import {
	companionFocus,
	companionStatus,
	disableCompanion,
	enableCompanion,
	noteCompanionSeen,
	repairCompanion,
	setCompanionFocus,
} from "./service.ts";
import { TailscaleError } from "./tailscale.ts";
import { transcribeNotebook, TranscribeError } from "./transcribe.ts";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: NO_STORE });
}

function error(message: string, status: number): Response {
	return json({ error: message }, status);
}

function remote(req: Request): boolean {
	return isRemoteRequest(req.headers, new URL(req.url).host);
}

/** Never fall back to desktop focus for an in-app notebook. */
function targetChat(req: Request, requested: unknown): { chatId: string } | Response {
	if (req.headers.has("x-learnharness-mobile")) {
		const chatId = mobileNotebookLesson(req, companionStore.readConfig());
		if (!chatId) return error("Pair this device again.", 403);
		if (requested !== undefined && requested !== chatId) return error("The notebook belongs to another lesson.", 409);
		if (!stores.chatStore.getChat(chatId)) return error("Lesson not found.", 404);
		return { chatId };
	}
	const focus = companionFocus();
	if (remote(req)) {
		noteCompanionSeen();
		if (!focus) return error("Open a session on the desktop first.", 409);
		if (requested !== undefined && requested !== focus) return error("The desktop switched to another session.", 409);
		return { chatId: focus };
	}
	const chatId = typeof requested === "string" && requested ? requested : focus;
	if (!chatId) return error("Open a session on the desktop first.", 409);
	return { chatId };
}

// ─── admin (desktop or owner-paired Settings session, checked in proxy.ts) ───────────────

export async function companionAdminStatus(): Promise<Response> {
	return json(await companionStatus());
}

export async function companionAdminEnable(): Promise<Response> {
	try {
		return json(await enableCompanion());
	} catch (err) {
		if (err instanceof TailscaleError) return error(err.message, 503);
		throw err;
	}
}

export async function companionAdminDisable(): Promise<Response> {
	return json(await disableCompanion());
}

export async function companionAdminRepair(): Promise<Response> {
	try {
		return json(await repairCompanion());
	} catch (err) {
		if (err instanceof TailscaleError) return error(err.message, 503);
		throw err;
	}
}

export async function companionAdminFocus(req: Request): Promise<Response> {
	const body = (await req.json().catch(() => null)) as { chatId?: unknown; seq?: unknown } | null;
	const chatId = typeof body?.chatId === "string" && /^[A-Za-z0-9_-]+$/.test(body.chatId) ? body.chatId : null;
	const seq = typeof body?.seq === "number" && Number.isFinite(body.seq) ? body.seq : Date.now();
	setCompanionFocus(chatId, seq);
	return json({ ok: true });
}

// ─── the iPad's surface ────────────────────────────────────────────────────

export type CompanionPrompt =
	| {
			type: "question";
			toolCallId: string;
			tool: string;
			question: string;
			details?: string;
			/** Free-form questions can be answered from the notebook; the rest stay on the desktop. */
			freeForm: boolean;
	  }
	| { type: "problem"; problemCallId: string; statement: string };

export interface CompanionState {
	chatId: string | null;
	title: string | null;
	kind: "teach" | "practice" | null;
	busy: boolean;
	prompt: CompanionPrompt | null;
	/** `sheet`: the page stores strokes part by part. */
	pages: Array<Pick<NotebookPage, "id" | "kind" | "version" | "sentVersion" | "hasContent" | "ext" | "updatedAt" | "chapter"> & { sheet: boolean }>;
}

function promptOf(messages: Parameters<typeof danglingQuestionOf>[0]): CompanionPrompt | null {
	const question = danglingQuestionOf(messages);
	if (question) {
		const input = (question.input ?? {}) as { question?: unknown; details?: unknown; options?: unknown };
		const kind = toolQuestionKind(question.tool);
		const options = parseOptionsIfString(input.options as string | unknown[] | undefined);
		const freeForm = kind === "explain" || (kind === "ask" && !(Array.isArray(options) && options.length > 0));
		return {
			type: "question",
			toolCallId: question.toolCallId,
			tool: question.tool,
			question: typeof input.question === "string" ? input.question : "",
			...(typeof input.details === "string" && input.details ? { details: input.details } : {}),
			freeForm,
		};
	}
	const problem = activeProblemOf(messages);
	if (problem) {
		const statement = (problem.input as { statement?: unknown } | null)?.statement;
		return { type: "problem", problemCallId: problem.toolCallId, statement: typeof statement === "string" ? statement : "" };
	}
	return null;
}

export function companionStateFor(chatId: string | null): CompanionState {
	const record = chatId ? stores.chatStore.getChat(chatId) : null;
	if (!chatId || !record) return { chatId: null, title: null, kind: null, busy: false, prompt: null, pages: [] };
	const notebook = stores.notebookStore.read(chatId);
	return {
		chatId,
		title: record.title,
		kind: record.kind === "practice" ? "practice" : "teach",
		busy: isTurnRunning(chatId),
		prompt: promptOf(record.messages),
		pages: (notebook?.pages ?? []).map(({ id, kind, version, sentVersion, hasContent, ext, updatedAt, parts, chapter }) => ({ id, kind, version, sentVersion, hasContent, ext, updatedAt, ...(chapter && { chapter }), sheet: parts !== undefined })),
	};
}

export async function companionState(req: Request): Promise<Response> {
	const requested = new URL(req.url).searchParams.get("chatId");
	const target = targetChat(req, requested ?? undefined);
	if (target instanceof Response) {
		// No focused session is a normal state for the iPad, not an error.
		return target.status === 409 && !req.headers.has("x-learnharness-mobile") && !companionFocus() ? json(companionStateFor(null)) : target;
	}
	return json(companionStateFor(target.chatId));
}

function imageExt(bytes: Buffer): "png" | "jpg" | null {
	if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
	if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
	return null;
}

function decodeImage(dataUrl: string): Buffer {
	return Buffer.from(dataUrl.replace(/^data:image\/[a-z]+;base64,/, ""), "base64");
}

/** The touched parts of a sheet save, or what is wrong with them. */
function sheetParts(value: unknown[]): SaveSheetPart[] | string {
	const parts: SaveSheetPart[] = [];
	for (const raw of value) {
		const part = raw as { col?: unknown; row?: unknown; strokes?: unknown } | null;
		if (typeof part !== "object" || part === null) return "Invalid sheet part.";
		if (!isNotebookPartIndex(part.col) || !isNotebookPartIndex(part.row)) return "Invalid sheet part.";
		if (part.strokes !== undefined && part.strokes !== null && typeof part.strokes !== "string") return "Invalid strokes.";
		parts.push({ col: part.col, row: part.row, strokes: part.strokes ?? null });
	}
	return parts;
}

/** The pictures of a sheet save, or what is wrong with them. */
function sheetPictures(value: unknown[]): SaveSheetPicture[] | string {
	const pictures: SaveSheetPicture[] = [];
	for (const raw of value) {
		const picture = raw as { x?: unknown; y?: unknown; width?: unknown; height?: unknown; image?: unknown } | null;
		if (typeof picture !== "object" || picture === null) return "Invalid sheet picture.";
		const { x, y, width, height } = picture;
		if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") return "Invalid sheet picture.";
		if (picture.image !== null && typeof picture.image !== "string") return "The picture is missing.";
		const image = picture.image === null ? null : decodeImage(picture.image);
		if (image && imageExt(image) !== "png") return "A sheet picture must be PNG.";
		pictures.push({ x, y, width, height, image });
	}
	return pictures;
}

/** PUT: save a page — an ink sheet (`parts`: the touched parts' strokes,
 *  `pictures`: all its pictures), or a photo (`image`). `image` with kind
 *  "ink" is the pre-sheet whole-page save. */
export async function companionSavePage(req: Request): Promise<Response> {
	const body = (await req.json().catch(() => null)) as {
		chatId?: unknown; pageId?: unknown; kind?: unknown; hasContent?: unknown; image?: unknown; strokes?: unknown;
		parts?: unknown; pictures?: unknown; full?: unknown; baseVersion?: unknown; chapter?: unknown; question?: unknown;
	} | null;
	if (!body) return error("Invalid JSON body.", 400);
	const target = targetChat(req, body.chatId);
	if (target instanceof Response) return target;
	if (!stores.chatStore.getChat(target.chatId)) return error("Unknown chat", 404);
	if (!isNotebookPageId(body.pageId)) return error("Invalid page id.", 400);
	const chapter = body.chapter;
	if (chapter !== undefined && (!isChapterTarget(chapter) || body.baseVersion !== 0)) {
		return error("Choose a chapter or enter a chapter name and color for a new page.", 400);
	}
	if (body.baseVersion !== undefined) {
		const saved = stores.notebookStore.read(target.chatId)?.pages.find(p => p.id === body.pageId);
		if ((saved?.version ?? 0) !== body.baseVersion) return error("This page changed on another device. Save your writing on a new page.", 409);
	}
	if (body.kind !== "ink" && body.kind !== "photo") return error("Invalid page kind.", 400);
	const question = typeof body.question === "string" && body.question.length <= 200 ? body.question : undefined;
	settleSentPages(target.chatId);
	if (Array.isArray(body.parts)) {
		if (body.kind !== "ink") return error("Only ink pages have parts.", 400);
		// An iPad still running the notebook that sent grid parts as pictures.
		if (!Array.isArray(body.pictures)) return error("The notebook was updated. Close it on the iPad and open it again.", 400);
		const parts = sheetParts(body.parts);
		if (typeof parts === "string") return error(parts, 400);
		const pictures = sheetPictures(body.pictures);
		if (typeof pictures === "string") return error(pictures, 400);
		try {
			const page = stores.notebookStore.saveSheet(target.chatId, {
				pageId: body.pageId, chapter,
				hasContent: body.hasContent !== false,
				parts,
				pictures,
				full: body.full === true,
				question,
			});
			emit("notebook-changed", { chatId: target.chatId });
			return json({ page });
		} catch (err) {
			if (err instanceof NotebookStoreError) return error(err.message, 400);
			throw err;
		}
	}
	if (typeof body.image !== "string") return error("The page image is missing.", 400);
	const image = decodeImage(body.image);
	const ext = imageExt(image);
	if (!ext) return error("The page image must be PNG or JPEG.", 400);
	if (body.strokes !== undefined && typeof body.strokes !== "string") return error("Invalid strokes.", 400);
	try {
		const page = stores.notebookStore.savePage(target.chatId, {
			pageId: body.pageId, chapter,
			kind: body.kind,
			hasContent: body.hasContent !== false,
			image,
			ext,
			question,
			...(typeof body.strokes === "string" ? { strokes: body.strokes } : {}),
		});
		emit("notebook-changed", { chatId: target.chatId });
		return json({ page });
	} catch (err) {
		if (err instanceof NotebookStoreError) return error(err.message, 400);
		throw err;
	}
}

/** PUT {chatId, pageId, chapter: {title, color}}: name the chapter at this
 *  page (see nameChapter in the store). Returns every page's new place. */
export async function companionNameChapter(req: Request): Promise<Response> {
	const body = (await req.json().catch(() => null)) as { chatId?: unknown; pageId?: unknown; chapter?: unknown } | null;
	if (!body) return error("Invalid JSON body.", 400);
	const target = targetChat(req, body.chatId);
	if (target instanceof Response) return target;
	if (!isNotebookPageId(body.pageId)) return error("Invalid page id.", 400);
	if (!isChapterTarget(body.chapter) || typeof body.chapter === "string") return error("Enter a chapter name of up to 80 characters.", 400);
	try {
		stores.notebookStore.nameChapter(target.chatId, body.pageId, body.chapter);
	} catch (err) {
		if (err instanceof NotebookStoreError) return error(err.message, 400);
		throw err;
	}
	emit("notebook-changed", { chatId: target.chatId });
	return json({ pages: companionStateFor(target.chatId).pages });
}

/** GET ?pageId: an ink page's strokes (the iPad reloads its notebook):
 *  `parts` holds one stroke document per stored sheet part, `strokes` the
 *  single document of a pre-sheet page. */
export async function companionReadPage(req: Request): Promise<Response> {
	const params = new URL(req.url).searchParams;
	const target = targetChat(req, params.get("chatId") ?? undefined);
	if (target instanceof Response) return target;
	const pageId = params.get("pageId");
	if (!isNotebookPageId(pageId)) return error("Invalid page id.", 400);
	const strokes = stores.notebookStore.readStrokes(target.chatId, pageId);
	return json({ strokes, parts: stores.notebookStore.readSheetStrokes(target.chatId, pageId) });
}

/** DELETE ?pageId: one page; DELETE ?keep: every page but that one. */
export async function companionDeletePage(req: Request): Promise<Response> {
	const params = new URL(req.url).searchParams;
	const target = targetChat(req, params.get("chatId") ?? undefined);
	if (target instanceof Response) return target;
	settleSentPages(target.chatId);
	// ?keep: every page but that one goes ("Keep only last page").
	const keep = params.get("keep");
	if (keep !== null) {
		if (!isNotebookPageId(keep)) return error("Invalid page id.", 400);
		return json({ deleted: stores.notebookStore.deletePagesExcept(target.chatId, keep) });
	}
	const pageId = params.get("pageId");
	if (!isNotebookPageId(pageId)) return error("Invalid page id.", 400);
	return json({ deleted: stores.notebookStore.deletePage(target.chatId, pageId) });
}

/** GET ?chatId&file: one snapshot (desktop answered cards, iPad photo pages). */
export async function companionFile(req: Request): Promise<Response> {
	const params = new URL(req.url).searchParams;
	const target = targetChat(req, params.get("chatId") ?? undefined);
	if (target instanceof Response) return target;
	const file = params.get("file");
	if (!isNotebookFileName(file)) return error("Invalid file.", 400);
	const bytes = stores.notebookStore.readImage(target.chatId, file);
	if (!bytes) return error("Not found.", 404);
	return new Response(new Uint8Array(bytes), {
		headers: {
			"Content-Type": file.endsWith(".png") ? "image/png" : "image/jpeg",
			// Versioned file names never change content.
			"Cache-Control": "private, max-age=31536000, immutable",
		},
	});
}

function attachmentsFor(chatId: string, pageIds: unknown): NotebookAttachment[] {
	const notebook = stores.notebookStore.read(chatId);
	if (!notebook) return [];
	const wanted = Array.isArray(pageIds) ? new Set(pageIds.filter(isNotebookPageId)) : null;
	// Transcription reads the CURRENT version of the chosen pages, sent or
	// not. Of a sheet it reads the changed pictures, or every picture when none changed.
	return changedPageAttachments({
		chatId,
		pages: notebook.pages
			.filter((p) => p.hasContent && p.version > 0 && (!wanted || wanted.has(p.id)))
			.map((p) => {
				if (p.pictures) {
					return p.pictures.some((picture) => picture.version > picture.sentVersion)
						? p
						: { ...p, pictures: p.pictures.map((picture) => ({ ...picture, sentVersion: 0 })) };
				}
				if (!p.parts) return { ...p, sentVersion: 0 };
				return p.parts.some((part) => isGridPicture(part) && part.version > part.sentVersion)
					? p
					: { ...p, parts: p.parts.map((part) => isGridPicture(part) ? { ...part, sentVersion: 0 } : part) };
			}),
	}).map((a) => ({ ...a, pageNumber: notebook.pages.findIndex((p) => p.id === a.pageId) + 1 }));
}

/** POST {chatId, pageIds?}: the vision slot's transcription of the pages. */
export async function companionTranscribe(req: Request): Promise<Response> {
	const body = (await req.json().catch(() => null)) as { chatId?: unknown; pageIds?: unknown } | null;
	if (!body) return error("Invalid JSON body.", 400);
	const target = targetChat(req, body.chatId);
	if (target instanceof Response) return target;
	try {
		const text = await transcribeNotebook(target.chatId, attachmentsFor(target.chatId, body.pageIds));
		return json({ text });
	} catch (err) {
		if (err instanceof TranscribeError) return error(err.message, err.status);
		console.error(`[companion ${target.chatId}] transcription failed:`, err);
		return error(err instanceof Error ? `Transcription failed: ${err.message}` : "Transcription failed.", 502);
	}
}

/** POST {chatId, target, text}: answer the pending free-form question (or
 *  submit thinking on the active practice problem) from the notebook. The
 *  turn runs server-side; the desktop attaches to it live. */
export async function companionAnswer(req: Request): Promise<Response> {
	const body = (await req.json().catch(() => null)) as { chatId?: unknown; target?: unknown; text?: unknown } | null;
	if (!body) return error("Invalid JSON body.", 400);
	const target = targetChat(req, body.chatId);
	if (target instanceof Response) return target;
	const text = typeof body.text === "string" ? body.text.trim() : "";
	if (!text) return error("Write or transcribe an answer first.", 400);
	if (typeof body.target !== "string" || !body.target) return error("Missing question.", 400);
	const record = stores.chatStore.getChat(target.chatId);
	if (!record) return error("Unknown chat", 404);
	if (isTurnRunning(target.chatId)) return error("The teacher is still responding. Try again in a moment.", 409);

	const prompt = promptOf(record.messages);
	let res: Response;
	if (prompt?.type === "question" && prompt.toolCallId === body.target) {
		if (!prompt.freeForm) return error("This question is answered on the desktop.", 409);
		const pending = danglingQuestionOf(record.messages)!;
		const qd = questionDataFromCall(toolQuestionKind(pending.tool), pending.toolCallId, pending.input as QuizToolInput);
		const answer = { ...buildAnswer(qd, { text }, pending.tool), via: "ipad" as const };
		res = await handleChatInput(target.chatId, { type: "answer", toolCallId: pending.toolCallId, answer }, undefined, undefined, "ipad");
	} else if (prompt?.type === "problem" && prompt.problemCallId === body.target) {
		res = await handleChatInput(target.chatId, { type: "thinking", problemCallId: prompt.problemCallId, text }, undefined, undefined, "ipad");
	} else {
		return error("That question was already answered.", 409);
	}
	if (!res.ok) {
		const detail = await res.json().catch(() => null) as { error?: string; message?: string } | null;
		return error(detail?.error ?? detail?.message ?? "The answer could not be sent.", res.status);
	}
	// The turn is server-owned: detaching this view never aborts it.
	await res.body?.cancel().catch(() => {});
	return json({ ok: true });
}
