"use client";
/**
 * The iPad companion notebook (/companion). Always-on scratch pages for the
 * session the desktop shows: Apple Pencil ink (fingers move the sheet, so a
 * resting palm never draws), camera photos of paper notes, autosave to the
 * desktop. Chapter pages and legacy endless sheets store strokes in a
 * grid of page-sized parts, and it is sent as pictures that follow the ink
 * (see ink.ts). What changed since the last answer rides along with
 * the next answer sent from either device; free-form questions and
 * practice problems can also be answered right here (transcribe → check →
 * send).
 *
 * The paper owns the screen: one slim bar on top, the drawing tools in a
 * floating pill. The question itself is read on the desktop.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type CSSProperties } from "react";
import { BookOpen, BookOpenText, File, Camera, Check, ChevronLeft, ChevronRight, Ellipsis, Eraser, Hand, Highlighter, Layers, Maximize, Plus, Redo2, Trash2, Undo2 } from "lucide-react";
import {
	diffStrokes,
	exportPicturePng,
	homePart,
	intersects,
	newPageId,
	parsePartKey,
	parseStrokes,
	partKey,
	partStrokes,
	photoToJpeg,
	sameRect,
	serializeStrokes,
	sheetPictures,
	strokeBounds,
	type InkTool,
	type Rect,
	type Stroke,
} from "./ink.ts";
import { Book, Contents } from "./book.tsx";
import type { ChapterTarget, NotebookPage } from "@/src/core";
import { Sheet, type SheetView } from "./sheet.ts";
import { nativeBridge, nativeRequest } from "./native-notebook.ts";

const TOKEN_KEY = "lh-companion-token";
const TOKEN_HEADER = "x-learnharness-companion";
const POLL_MS = 2000;
const SAVE_DELAY_MS = 800;

type Prompt =
	| { type: "question"; toolCallId: string; tool: string; question: string; details?: string; freeForm: boolean }
	| { type: "problem"; problemCallId: string; statement: string };

interface ServerPage {
	chapter?: NotebookPage["chapter"];
	id: string;
	kind: "ink" | "photo";
	version: number;
	sentVersion: number;
	hasContent: boolean;
	ext: "png" | "jpg";
	/** Stored part by part (false: not saved that way yet). */
	sheet?: boolean;
}

interface CompanionState {
	chatId: string | null;
	title: string | null;
	kind: "teach" | "practice" | null;
	busy: boolean;
	prompt: Prompt | null;
	pages: ServerPage[];
}

interface Page extends ServerPage {
	strokes: Stroke[];
	photoUrl?: string;
	dirty: boolean;
}

type Connection = "connecting" | "ok" | "unpaired" | "offline";

const COLORS = [
	{ name: "Black", value: "#1a1a1a" },
	{ name: "Blue", value: "#1d4ed8" },
	{ name: "Red", value: "#dc2626" },
	{ name: "Green", value: "#15803d" },
];
const HIGHLIGHT = "#facc15";
const WIDTHS = [3, 5, 9];
/** How close (CSS px) a running stroke may come before the tool pill steps aside. */
const CROWD_MARGIN = 56;

function readToken(): string | null {
	if (typeof window === "undefined") return null;
	const fromHash = new URLSearchParams(window.location.hash.slice(1)).get("k");
	if (fromHash) {
		localStorage.setItem(TOKEN_KEY, fromHash);
		// Drop the secret from the address bar (and from home-screen bookmarks).
		history.replaceState(null, "", window.location.pathname);
		return fromHash;
	}
	return localStorage.getItem(TOKEN_KEY);
}

const onViewport = (changed: () => void) => {
	visualViewport?.addEventListener("resize", changed);
	return () => visualViewport?.removeEventListener("resize", changed);
};
/** How far the keyboard reaches over the page. The page keeps its size, so nothing jumps under the pen. */
const keyboardHeight = () => visualViewport ? Math.max(0, Math.floor(innerHeight - visualViewport.height * visualViewport.scale)) : 0;

export function NotebookApp() {
	const keyboard = useSyncExternalStore(onViewport, keyboardHeight, () => 0);
	const [embedded, setEmbedded] = useState(false);
	const [token, setToken] = useState<string | null>(null);
	const [connection, setConnection] = useState<Connection>("connecting");
	const [state, setState] = useState<CompanionState | null>(null);
	const [pages, setPages] = useState<Page[]>([]);
	const [selected, setSelected] = useState<string | null>(null);
	const [single, setSingle] = useState<boolean | null>(null);
	const [wide, setWide] = useState(false);
	useEffect(() => {
		const query = window.matchMedia("(min-width: 740px)");
		const resize = () => setWide(query.matches);
		resize();
		query.addEventListener("change", resize);
		return () => query.removeEventListener("change", resize);
	}, []);
	const [adding, setAdding] = useState(false);
	const addingRef = useRef(false);
	const [tool, setTool] = useState<InkTool | "eraser">("pen");
	const [color, setColor] = useState(COLORS[0]!.value);
	const [width, setWidth] = useState(WIDTHS[1]!);
	const [fingerDraws, setFingerDraws] = useState(false);
	const [open, setOpen] = useState<"width" | "more" | null>(null);
	/** A stroke is running close to the tool pill: the pill steps aside. */
	const [crowded, setCrowded] = useState(false);
	/** Undo/redo depth per page, mirrored from the stacks so the buttons can grey out. */
	const [history, setHistory] = useState<Record<string, { undo: number; redo: number }>>({});
	const [answer, setAnswer] = useState<{ text: string; busy: "transcribing" | "sending" | null; error: string | null } | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [answered, setAnswered] = useState<string | null>(null);
	/** Bumped by "Show everything": the open sheet zooms out to all its ink. */
	const [fitRequest, setFitRequest] = useState(0);

	const tokenRef = useRef<string | null>(null);
	const loadedChat = useRef<string | null>(null);
	const pagesRef = useRef<Page[]>([]);
	const undo = useRef(new Map<string, Stroke[][]>());
	const redo = useRef(new Map<string, Stroke[][]>());
	const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
	const saving = useRef(new Map<string, Promise<void>>());
	const failedSaves = useRef(new Set<string>());
	const photoPending = useRef(false);
	/** Per ink page: the storage parts whose strokes changed since the last save. */
	const dirtyParts = useRef(new Map<string, Set<string>>());
	/** Per ink page: where ink changed since the last save (pictures there are drawn again). */
	const dirtyInk = useRef(new Map<string, Rect[]>());
	/** Per ink page: the pictures the desktop holds, as last saved from here. */
	const savedPictures = useRef(new Map<string, Rect[]>());
	/** Per ink page: where the sheet was last looked at. */
	const views = useRef(new Map<string, SheetView>());
	const photoInput = useRef<HTMLInputElement>(null);
	const pill = useRef<HTMLDivElement>(null);

	useEffect(() => { pagesRef.current = pages; }, [pages]);

	// An open popover closes on Escape or on a touch anywhere outside it. The
	// touch itself still lands, so a Pencil stroke begun on the paper is kept.
	useEffect(() => {
		if (!open) return;
		const onDown = (e: PointerEvent) => { if (!(e.target as Element).closest?.("[data-pop]")) setOpen(null); };
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
		document.addEventListener("pointerdown", onDown, true);
		document.addEventListener("keydown", onKey);
		return () => { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("keydown", onKey); };
	}, [open]);

	const api = useCallback(async (path: string, init: RequestInit = {}): Promise<Response> => {
		const bridge = nativeBridge();
		if (bridge) {
			const response = await nativeRequest(bridge, path, init);
			if (response.status === 403) setConnection("unpaired");
			return response;
		}
		const headers = new Headers(init.headers);
		if (tokenRef.current) headers.set(TOKEN_HEADER, tokenRef.current);
		if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
		const res = await fetch(path, { ...init, headers, cache: "no-store" });
		if (res.status === 403) setConnection("unpaired");
		return res;
	}, []);

	// ─── loading a session's notebook ──────────────────────────────────────
	const loadNotebook = useCallback(async (s: CompanionState) => {
		const before = pagesRef.current;
		const loaded: Page[] = await Promise.all(s.pages.map(async (p): Promise<Page> => {
			if (p.kind === "ink") {
				const res = await api(`/api/companion/page?chatId=${encodeURIComponent(s.chatId!)}&pageId=${p.id}`);
				// Never open a page as blank because its ink failed to load: the
				// next save would overwrite it. The poll tries again.
				if (!res.ok) throw new Error("The page could not be loaded.");
				const body = await res.json() as { strokes: string | null; parts?: string[] };
				return { ...p, strokes: [...parseStrokes(body.strokes), ...(body.parts ?? []).flatMap((part) => parseStrokes(part))], dirty: false };
			}
			const res = await api(`/api/companion/file?chatId=${encodeURIComponent(s.chatId!)}&file=${p.id}-v${p.version}.${p.ext}`);
			return { ...p, strokes: [], dirty: false, ...(res.ok ? { photoUrl: URL.createObjectURL(await res.blob()) } : {}) };
		}));
		if (loadedChat.current === s.chatId && (before !== pagesRef.current || addingRef.current || photoPending.current || saving.current.size || saveTimers.current.size)) {
			for (const p of loaded) if (p.photoUrl) URL.revokeObjectURL(p.photoUrl);
			return;
		}
		for (const p of before) if (p.photoUrl) URL.revokeObjectURL(p.photoUrl);
		undo.current.clear();
		redo.current.clear();
		dirtyParts.current.clear();
		dirtyInk.current.clear();
		savedPictures.current.clear();
		failedSaves.current.clear();
		views.current.clear();
		setHistory({});
		if (loadedChat.current !== s.chatId) { setSelected(null); setSingle(null); setOpen(null); setNotice(null); }
		pagesRef.current = loaded;
		loadedChat.current = s.chatId;
		setPages(loaded);
		setSelected(id => loaded.some(p => p.id === id) ? id : null);
	}, [api]);

	// ─── polling the desktop ───────────────────────────────────────────────
	useEffect(() => {
		const native = !!nativeBridge();
		setEmbedded(native);
		if (native) setFingerDraws(location.hash === "#finger");
		tokenRef.current = native ? null : readToken();
		setToken(tokenRef.current);
		if (!native && !tokenRef.current) {
			setConnection("unpaired");
			return;
		}
		let live = true;
		let polling = false;
		const poll = async () => {
			if (document.visibilityState !== "visible" || polling) return;
			polling = true;
			const before = pagesRef.current;
			try {
				const res = await api("/api/companion/state");
				if (!live || res.status === 403) return;
				if (!res.ok) { setConnection("offline"); return; }
				const next = await res.json() as CompanionState;
				setConnection("ok");
				setState(next);
				if (next.chatId !== loadedChat.current) {
					if (next.chatId) await loadNotebook(next);
					else { loadedChat.current = null; setPages([]); }
				} else if (next.chatId && before === pagesRef.current && !addingRef.current && !photoPending.current && !saving.current.size && !saveTimers.current.size && !pagesRef.current.some(p => p.dirty) &&
					(next.pages.some(sp => !pagesRef.current.some(p => p.id === sp.id && p.version === sp.version)) ||
					pagesRef.current.some(p => p.version && !next.pages.some(sp => sp.id === p.id)))) {
					// An edit on the other device changed ink, not just its sent flag.
					await loadNotebook(next);
				} else {
					// Server truth for versions (answers mark pages sent).
					setPages((prev) => prev.map((p) => {
						const sp = next.pages.find((x) => x.id === p.id);
						return sp && sp.version === p.version ? { ...p, sentVersion: sp.sentVersion } : p;
					}));
				}
			} catch {
				if (live) setConnection("offline");
			} finally { polling = false; }
		};
		void poll();
		const timer = setInterval(() => void poll(), POLL_MS);
		const onVisible = () => void poll();
		document.addEventListener("visibilitychange", onVisible);
		return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
	}, [api, loadNotebook]);

	// ─── saving ────────────────────────────────────────────────────────────
	/** Upload what changed on a sheet: the strokes of the touched storage
	 *  parts, and the pictures the change reached. Resolves when the attempt
	 *  is over; a failed one leaves the page dirty for the next stroke to retry. */
	const uploadPage = useCallback(async (pageId: string): Promise<void> => {
		const chatId = loadedChat.current;
		const page = pagesRef.current.find((p) => p.id === pageId);
		if (!chatId || !page || page.kind !== "ink" || !page.dirty) return;
		const strokes = page.strokes;
		// A page not stored as a sheet yet is sent whole, so none of its ink is lost.
		const full = !page.sheet;
		const touched = dirtyParts.current.get(pageId) ?? new Set<string>();
		const inked = dirtyInk.current.get(pageId) ?? [];
		dirtyParts.current.set(pageId, new Set());
		dirtyInk.current.set(pageId, []);
		const keys = new Set(touched);
		if (full) for (const s of strokes) keys.add(partKey(homePart(s).col, homePart(s).row));
		const settle = (saved: ServerPage | null) => {
			// A queued upload or a transcription can run before React commits.
			pagesRef.current = pagesRef.current.map((p) => p.id === pageId
				? { ...p, ...(saved ? { version: saved.version, sentVersion: saved.sentVersion, hasContent: saved.hasContent, sheet: true } : {}), dirty: p.strokes !== strokes }
				: p);
			setPages(pagesRef.current);
		};
		if (keys.size === 0 && inked.length === 0 && !full) { settle(null); return; }
		const fail = (message: string) => {
			failedSaves.current.add(pageId);
			const waiting = dirtyParts.current.get(pageId) ?? new Set<string>();
			for (const key of touched) waiting.add(key);
			dirtyParts.current.set(pageId, waiting);
			dirtyInk.current.set(pageId, [...inked, ...(dirtyInk.current.get(pageId) ?? [])]);
			// What the desktop holds is no longer known: the next save sends every picture.
			savedPictures.current.delete(pageId);
			setNotice(message);
		};
		try {
			const parts = [...keys].map((key) => {
				const { col, row } = parsePartKey(key);
				const stored = partStrokes(strokes, col, row);
				return { col, row, strokes: stored.length > 0 ? serializeStrokes(stored) : null };
			});
			const held = savedPictures.current.get(pageId) ?? [];
			const layout = sheetPictures(strokes);
			const pictures = layout.map((rect) => {
				const kept = held.some((h) => sameRect(h, rect)) && !inked.some((box) => intersects(box, rect));
				return { x: rect.x0, y: rect.y0, width: rect.x1 - rect.x0, height: rect.y1 - rect.y0, image: kept ? null : exportPicturePng(strokes, rect) };
			});
			const res = await api("/api/companion/page", {
				method: "PUT",
				body: JSON.stringify({ chatId, pageId, kind: "ink", baseVersion: page.version, hasContent: strokes.length > 0, full, parts, pictures }),
			});
			if (!res.ok) {
				const detail = await res.json().catch(() => null) as { error?: string } | null;
				fail(detail?.error ?? "Saving failed. It will retry on your next stroke.");
				return;
			}
			const { page: saved } = await res.json() as { page: ServerPage };
			failedSaves.current.delete(pageId);
			savedPictures.current.set(pageId, layout);
			settle(saved);
			setNotice(null);
		} catch {
			fail("Saving failed. It will retry on your next stroke.");
		}
	}, [api]);

	/** Saves of one page run one after another, so an older upload can never land on top of a newer one. */
	const savePage = useCallback((pageId: string): Promise<void> => {
		const run = (saving.current.get(pageId) ?? Promise.resolve()).then(() => uploadPage(pageId));
		saving.current.set(pageId, run);
		void run.finally(() => { if (saving.current.get(pageId) === run) saving.current.delete(pageId); });
		return run;
	}, [uploadPage]);

	const scheduleSave = useCallback((pageId: string) => {
		const timers = saveTimers.current;
		clearTimeout(timers.get(pageId));
		timers.set(pageId, setTimeout(() => { timers.delete(pageId); void savePage(pageId); }, SAVE_DELAY_MS));
	}, [savePage]);

	/** Save everything now (before transcribing or answering). */
	const flushSaves = useCallback(async () => {
		for (const [pageId, timer] of saveTimers.current) {
			clearTimeout(timer);
			saveTimers.current.delete(pageId);
			await savePage(pageId);
		}
		await Promise.all(saving.current.values());
	}, [savePage]);

	// ─── editing ───────────────────────────────────────────────────────────
	const page = pages.find(p => p.id === selected);
	const group = pages.filter(p => p.chapter?.id === page?.chapter?.id);
	const current = group.findIndex(p => p.id === selected);
	const number = page?.chapter?.number ?? current + 1;
	const spread = !!page?.chapter && !(single ?? !wide);
	const choose = (p: Page) => { setOpen(null); setSelected(p.id); };

	// Done and Transcribe must await the last stroke, even inside the debounce
	// interval. Never dismiss the sheet or read stale pictures after a failure.
	useEffect(() => {
		if (!embedded) return;
		window.prepareNotebook = async () => {
			if (addingRef.current) throw new Error("Please wait for the page to finish saving.");
			if (photoPending.current) throw new Error("Please wait for the photo to finish saving.");
			for (const id of failedSaves.current) {
				if (!saveTimers.current.has(id) && !saving.current.has(id)) void savePage(id);
			}
			await flushSaves();
			if (failedSaves.current.size || saveTimers.current.size) throw new Error("Your writing has not been saved. Check the connection and try again.");
			const changed = pagesRef.current.filter(p => p.hasContent && p.version > p.sentVersion);
			const selected = changed.length ? changed : pagesRef.current.filter(p => p.id === page?.id && p.hasContent);
			return { pageIds: selected.map(p => p.id), changed: changed.length };
		};
		return () => { delete window.prepareNotebook; };
	}, [embedded, page?.id, flushSaves, savePage]);

	const setStrokes = useCallback((pageId: string, strokes: Stroke[], recordUndo: boolean) => {
		const before = pagesRef.current.find((p) => p.id === pageId)?.strokes ?? [];
		const { added, removed } = diffStrokes(before, strokes);
		const touched = dirtyParts.current.get(pageId) ?? new Set<string>();
		const inked = dirtyInk.current.get(pageId) ?? [];
		for (const s of [...added, ...removed]) {
			const home = homePart(s);
			touched.add(partKey(home.col, home.row));
			inked.push(strokeBounds(s));
		}
		dirtyParts.current.set(pageId, touched);
		dirtyInk.current.set(pageId, inked);
		if (recordUndo) {
			const stack = undo.current.get(pageId) ?? [];
			stack.push(before);
			if (stack.length > 200) stack.shift();
			undo.current.set(pageId, stack);
			redo.current.delete(pageId);
		}
		setPages((prev) => {
			const next = prev.map((p) => p.id === pageId ? { ...p, strokes, dirty: true } : p);
			pagesRef.current = next;
			return next;
		});
		scheduleSave(pageId);
		setHistory((h) => ({ ...h, [pageId]: { undo: undo.current.get(pageId)?.length ?? 0, redo: redo.current.get(pageId)?.length ?? 0 } }));
	}, [scheduleSave]);

	const step = (from: Map<string, Stroke[][]>, to: Map<string, Stroke[][]>) => {
		if (!page) return;
		const stack = from.get(page.id);
		const prev = stack?.pop();
		if (!prev) return;
		to.set(page.id, [...(to.get(page.id) ?? []), page.strokes]);
		setStrokes(page.id, prev, false);
	};

	// Save the blank page before opening it. Its position then survives a reload
	// even if the learner writes on the facing page first.
	const addPage = async (chapter: ChapterTarget) => {
		const chatId = loadedChat.current;
		if (!chatId || addingRef.current) return;
		addingRef.current = true;
		setAdding(true);
		setNotice(null);
		try {
			const res = await api("/api/companion/page", {
				method: "PUT",
				body: JSON.stringify({ chatId, pageId: newPageId(), chapter, baseVersion: 0, kind: "ink",
					hasContent: false, full: true, parts: [], pictures: [] }),
			});
			const result = await res.json() as { page?: ServerPage; error?: string };
			if (chatId !== loadedChat.current) return;
			if (!res.ok || !result.page?.chapter) {
				setNotice(result.error ?? "Could not create the page. Reopen the notebook and try again.");
				return;
			}
			const fresh: Page = { ...result.page, sheet: true, dirty: false, strokes: [] };
			setPages(prev => [...prev, fresh]);
			choose(fresh);
		} catch {
			if (chatId === loadedChat.current) setNotice("Could not save the new page. Check your connection.");
		} finally {
			addingRef.current = false;
			setAdding(false);
		}
	};

	const deletePage = async () => {
		if (!page || !loadedChat.current) return;
		const chatId = loadedChat.current;
		if (!confirm(`Delete page ${number} from ${page.chapter?.title ?? "Earlier notes"}?${page.chapter && group.length === 1 ? " This removes the empty chapter too." : ""} Pages already sent with an answer stay in that answer.`)) return;
		await flushSaves();
		if (chatId !== loadedChat.current) return;
		try {
			const res = await api(`/api/companion/page?chatId=${encodeURIComponent(chatId)}&pageId=${page.id}`, { method: "DELETE" });
			if (chatId !== loadedChat.current) return;
			if (!res.ok) { setNotice("Could not delete the page."); return; }
		} catch { setNotice("Could not delete the page."); return; }
		failedSaves.current.delete(page.id);
		dirtyParts.current.delete(page.id);
		dirtyInk.current.delete(page.id);
		savedPictures.current.delete(page.id);
		views.current.delete(page.id);
		undo.current.delete(page.id);
		redo.current.delete(page.id);
		if (page.photoUrl) URL.revokeObjectURL(page.photoUrl);
		setPages(prev => prev.filter(p => p.id !== page.id));
		setSelected(group[current + 1]?.id ?? group[current - 1]?.id ?? null);
	};

	/** "Keep only last page": every page but the last goes, in one server call. */
	const keepLastPage = async () => {
		const chatId = loadedChat.current;
		const last = pages[pages.length - 1];
		if (!chatId || !last || pages.length < 2) return;
		const through = pages.length - 1;
		if (!confirm(`Delete ${through === 1 ? "page 1" : `pages 1–${through}`}? The last page stays. Pages already sent with an answer stay in that answer.`)) return;
		const gone = pages.slice(0, -1);
		for (const p of gone) {
			clearTimeout(saveTimers.current.get(p.id));
			saveTimers.current.delete(p.id);
		}
		await Promise.all(gone.map((p) => saving.current.get(p.id)));
		const res = await api(`/api/companion/page?chatId=${encodeURIComponent(chatId)}&keep=${last.id}`, { method: "DELETE" });
		if (!res.ok) {
			const detail = await res.json().catch(() => null) as { error?: string } | null;
			setNotice(detail?.error ?? "The pages could not be deleted.");
			return;
		}
		for (const p of gone) {
			failedSaves.current.delete(p.id);
			dirtyParts.current.delete(p.id);
			dirtyInk.current.delete(p.id);
			savedPictures.current.delete(p.id);
			views.current.delete(p.id);
			undo.current.delete(p.id);
			redo.current.delete(p.id);
			if (p.photoUrl) URL.revokeObjectURL(p.photoUrl);
		}
		setPages((prev) => prev.filter((p) => p.id === last.id));
		setSelected(last.id);
	};

	const onPhoto = async (e: ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		e.target.value = "";
		const chatId = loadedChat.current;
		if (!file || !chatId) return;
		setNotice("Adding photo…");
		photoPending.current = true;
		try {
			const image = await photoToJpeg(file);
			const pageId = newPageId();
			const res = await api("/api/companion/page", { method: "PUT", body: JSON.stringify({ chatId, pageId, chapter: page?.chapter?.id, baseVersion: 0, kind: "photo", hasContent: true, image }) });
			if (!res.ok) {
				const detail = await res.json().catch(() => null) as { error?: string } | null;
				setNotice(detail?.error ?? "The photo could not be added.");
				return;
			}
			const { page: saved } = await res.json() as { page: ServerPage };
			if (chatId !== loadedChat.current) return;
			const photo = { ...saved, strokes: [], dirty: false, photoUrl: URL.createObjectURL(file) };
			setPages(prev => [...prev, photo]);
			choose(photo);
			setNotice(null);
		} catch {
			setNotice("The photo could not be read.");
		} finally { photoPending.current = false; }
	};

	// ─── answering from the notebook ───────────────────────────────────────
	const prompt = state?.prompt ?? null;
	const answerable = prompt !== null && (prompt.type === "problem" || prompt.freeForm);
	const answerTarget = prompt?.type === "question" ? prompt.toolCallId : prompt?.type === "problem" ? prompt.problemCallId : null;

	const transcribe = async () => {
		setAnswer((a) => ({ text: a?.text ?? "", busy: "transcribing", error: null }));
		await flushSaves();
		const ids = new Set(pagesRef.current.filter((p) => p.hasContent && p.version > p.sentVersion).map((p) => p.id));
		if (page?.hasContent) ids.add(page.id);
		const pageIds = pagesRef.current.filter((p) => ids.has(p.id)).map((p) => p.id);
		const res = await api("/api/companion/transcribe", { method: "POST", body: JSON.stringify({ chatId: loadedChat.current, pageIds }) });
		const body = await res.json().catch(() => null) as { text?: string; error?: string } | null;
		setAnswer((a) => res.ok
			? { text: body?.text ?? "", busy: null, error: null }
			: { text: a?.text ?? "", busy: null, error: body?.error ?? "Transcription failed." });
	};

	const send = async () => {
		if (!answer || !answerTarget) return;
		setAnswer({ ...answer, busy: "sending", error: null });
		await flushSaves();
		const res = await api("/api/companion/answer", {
			method: "POST",
			body: JSON.stringify({ chatId: loadedChat.current, target: answerTarget, text: answer.text }),
		});
		const body = await res.json().catch(() => null) as { error?: string } | null;
		if (!res.ok) {
			setAnswer((a) => a && { ...a, busy: null, error: body?.error ?? "The answer could not be sent." });
			return;
		}
		setAnswer(null);
		setAnswered(answerTarget);
		setNotice("Answer sent. The teacher is responding on the desktop.");
		setTimeout(() => setNotice(null), 4000);
	};

	// ─── render ────────────────────────────────────────────────────────────
	if (embedded && connection === "unpaired") return <Centered>Reconnect this device in Learning Harness.</Centered>;
	if (connection === "unpaired" || (!embedded && !token)) {
		return (
			<Centered>
				<h1 className="text-lg">Not paired</h1>
				<p className="mt-2 max-w-md text-sm text-muted-foreground">
					On your computer, open LearnHarness → Settings → iPad companion, switch it on, and scan the code with this iPad&apos;s camera.
				</p>
			</Centered>
		);
	}

	const changed = (p: Page) => p.hasContent && (p.dirty || p.version > p.sentVersion);

	const hasSession = loadedChat.current !== null && loadedChat.current === state?.chatId;
	const close = () => setOpen(null);
	const toggle = (which: "width" | "more") => setOpen((o) => o === which ? null : which);
	const stacks = page ? history[page.id] : undefined;
	// The last known state says nothing once the computer is unreachable.
	const busy = connection === "ok" && state?.busy === true;
	// Hidden for the prompt just answered, until the desktop moves on.
	const canAnswer = !embedded && connection === "ok" && answerable && !busy && answerTarget !== answered;
	const inkColor = tool === "highlighter" ? HIGHLIGHT : color;
	// Width dots are drawn in the pen colour; near-black ink would vanish on the dark pill.
	const glyphColor = color === COLORS[0]!.value ? "var(--foreground)" : color;

	const sheetOpen = hasSession && page?.kind === "ink";
	const addToChapter = () => { if (page?.chapter) void addPage(page.chapter.id); };
	const renderPage = (leaf: Page) => leaf.kind === "photo" ? (
		// eslint-disable-next-line @next/next/no-img-element -- blob URL
		<img src={leaf.photoUrl} alt={`Photo page ${leaf.chapter?.number ?? number}`} className={leaf.chapter ? "absolute inset-0 size-full object-contain" : "mx-auto w-full max-w-[1400px] rounded-sm bg-white"} />
	) : (
		<InkSurface
			key={leaf.id}
			fixed={!!leaf.chapter}
			pageId={leaf.id}
			views={views}
			fitRequest={fitRequest}
			strokes={leaf.strokes}
			tool={tool}
			color={inkColor}
			width={tool === "highlighter" ? 26 : width}
			fingerDraws={fingerDraws}
			keyboard={keyboard}
			onChange={(strokes, recordUndo) => { setSelected(leaf.id); setStrokes(leaf.id, strokes, recordUndo); }}
			avoid={pill}
			onCrowded={setCrowded}
		/>
	);

	return (
		<div className="flex h-dvh flex-col select-none [-webkit-touch-callout:none]" style={{ paddingTop: "env(safe-area-inset-top)", "--keyboard": `${keyboard}px` } as CSSProperties}>
			{/* The one bar: session status · pager · Answer and menu. The paper gets everything else. */}
			<header className="relative z-30 flex h-11 shrink-0 items-center justify-between border-b border-border bg-background px-1 font-ui sm:px-3">
				<div className={`min-w-0 flex-1 items-center gap-2 ${page ? "hidden sm:flex" : "flex"}`}>
					<span className={`size-2 shrink-0 rounded-full ${connection === "ok" ? "bg-success" : connection === "offline" ? "bg-error" : "bg-warning"}`} />
					<span className="min-w-0 truncate text-sm text-muted-foreground">
						{connection === "offline" ? "Can't reach your computer" : state?.title ?? (embedded ? "Opening notebook…" : "No session open on the desktop")}
					</span>
					{/* The slot is always reserved, so the title never shifts when the teacher starts or stops. */}
					<span
						{...(busy ? { role: "status", "aria-label": "Teacher is responding", title: "Teacher is responding" } : { "aria-hidden": true })}
						className={`ml-1 flex shrink-0 items-center gap-[3px] ${busy ? "" : "invisible"}`}
					>
						{[0, 1, 2].map((i) => (
							<span key={i} className="size-[5px] rounded-full bg-foreground motion-safe:animate-pulse" style={{ animationDelay: `${i * 200}ms` }} />
						))}
					</span>
				</div>

				<div className="flex items-center">
					{hasSession && page && (
						<>
							<BarButton label="Contents" onClick={() => { close(); setSelected(null); }}>
								<BookOpenText className="size-5" />
							</BarButton>
							<BarButton label="Previous page" disabled={current <= 0} onClick={() => choose(group[current - 1]!)}>
								<ChevronLeft className="size-5" />
							</BarButton>
							<span className="flex items-center justify-center gap-1 text-sm tabular-nums">
								{number}/{group.at(-1)?.chapter?.number ?? group.length}
								{changed(page) && <span className="size-2 rounded-full bg-blue-400" />}
							</span>
							<BarButton label="Next page" disabled={current >= group.length - 1} onClick={() => choose(group[current + 1]!)}>
								<ChevronRight className="size-5" />
							</BarButton>
							{page.chapter && <>
								<BarButton label={spread ? "Single page" : "Facing pages"} onClick={() => { close(); setSingle(spread); }}>
									{spread ? <File className="size-5" /> : <BookOpen className="size-5" />}
								</BarButton>
								<BarButton label="New page" disabled={adding} onClick={() => { close(); addToChapter(); }}>
									<Plus className="size-5" />
								</BarButton>
							</>}
						</>
					)}
				</div>

				{/* The menu button is outermost so it never moves when Answer comes and goes. */}
				<div className="flex items-center justify-end gap-1 sm:flex-1">
					{canAnswer && (
						<button
							type="button"
							onClick={() => { close(); setAnswer({ text: "", busy: null, error: null }); void transcribe(); }}
							className="flex h-11 items-center"
						>
							<span className="flex h-9 items-center rounded-full bg-foreground px-2 text-sm font-medium text-background sm:px-4">Answer</span>
						</button>
					)}
					<div className="relative" data-pop>
						<BarButton label="More" active={open === "more"} expanded={open === "more"} disabled={!hasSession || !page} onClick={() => toggle("more")}>
							<Ellipsis className="size-5" />
						</BarButton>
						{open === "more" && (
							<div className="absolute top-full right-0 mt-1 w-60 rounded-2xl border border-border bg-popover p-1 text-[15px] shadow-xl">
								<MenuItem icon={<Hand className="size-[18px]" />} checked={fingerDraws} onClick={() => { setFingerDraws((f) => !f); close(); }}>
									<span className="flex-1">Finger drawing</span>
									{fingerDraws && <Check className="size-[18px]" />}
								</MenuItem>
								<MenuItem icon={<Maximize className="size-[18px]" />} disabled={!sheetOpen || (!page.chapter && page.strokes.length === 0)} onClick={() => { close(); setFitRequest((n) => n + 1); }}>Show everything</MenuItem>
								<MenuItem icon={<Camera className="size-[18px]" />} onClick={() => { close(); photoInput.current?.click(); }}>Add photo</MenuItem>
								{!pages.some(p => p.chapter) && <MenuItem icon={<Layers className="size-[18px]" />} destructive disabled={pages.length < 2} onClick={() => { close(); void keepLastPage(); }}>Keep only last page</MenuItem>}
								<MenuItem icon={<Trash2 className="size-[18px]" />} destructive disabled={!page} onClick={() => { close(); void deletePage(); }}>Delete page</MenuItem>
							</div>
						)}
					</div>
					<input ref={photoInput} type="file" accept="image/*" className="hidden" onChange={(e) => void onPhoto(e)} />
				</div>
			</header>

			<div className="relative min-h-0 flex-1">
				{/* The page: an ink sheet fills the screen and moves itself; a photo scrolls. */}
				<main className={`absolute inset-0 ${sheetOpen ? "overflow-hidden bg-white" : "overflow-y-auto bg-neutral-800 px-2 pt-2 pb-24"}`}>
					{!hasSession ? (
						<Centered>
							<p className="text-sm text-muted-foreground">{embedded ? (connection === "offline" ? "Check Tailscale and keep Learning Harness open on Windows." : "Opening notebook…") : "Open a session on the desktop. Its notebook will appear here."}</p>
						</Centered>
					) : !page ? (
						<Contents key={state?.chatId} pages={pages} title={state?.title ?? "Notebook"} busy={adding}
							onCreate={chapter => void addPage(chapter)} onOpen={choose} changed={changed} />
					) : page.chapter ? (
						<Book group={group} active={page} spread={spread} choose={choose} render={renderPage} add={addToChapter} changed={changed} />
					) : renderPage(page)}
				</main>

				{notice && (
					<p role="status" className="pointer-events-none absolute top-2 left-1/2 z-10 max-w-[90%] -translate-x-1/2 rounded-full border border-border bg-popover px-4 py-2 text-center font-ui text-sm shadow-lg">
						{notice}
					</p>
				)}

				{/* Drawing tools float over the paper. Only the buttons take touches, and the
				    pill steps aside when a stroke comes close, so it never blocks the pen. */}
				{hasSession && page?.kind === "ink" && (
					<div
						ref={pill}
						className={`pointer-events-none absolute left-1/2 z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-border bg-popover/95 px-1.5 py-1 shadow-xl backdrop-blur transition-opacity duration-200 ${crowded ? "opacity-20" : "[&_button]:pointer-events-auto"}`}
						style={{ bottom: "calc(max(env(safe-area-inset-bottom), var(--keyboard)) + 12px)" }}
					>
						{/* Hangs off the pill's left end, so the tools stay put when it comes and goes. */}
						{fingerDraws && (
							<button
								type="button"
								aria-label="Finger drawing"
								aria-pressed
								title="Finger drawing is on. Tap to turn off"
								onClick={() => { close(); setFingerDraws(false); }}
								className="absolute right-full mr-2 flex size-12 items-center justify-center rounded-full bg-foreground text-background shadow-xl max-sm:bottom-full max-sm:right-auto max-sm:left-0 max-sm:mb-2"
							>
								<Hand className="size-5" />
							</button>
						)}
						{COLORS.map((c) => (
							<ToolButton
								key={c.value}
								label={`${c.name} pen`}
								active={tool === "pen" && color === c.value}
								remembered={tool !== "pen" && color === c.value}
								onClick={() => { close(); setTool("pen"); setColor(c.value); }}
							>
								<Swatch color={c.value} size={20} />
							</ToolButton>
						))}
						<span className="mx-1 h-6 w-px bg-border" />
						<ToolButton label="Highlighter" active={tool === "highlighter"} onClick={() => { close(); setTool("highlighter"); }}>
							<Highlighter className="size-5" style={{ color: HIGHLIGHT }} />
						</ToolButton>
						<ToolButton label="Eraser" active={tool === "eraser"} onClick={() => { close(); setTool("eraser"); }}>
							<Eraser className="size-5" />
						</ToolButton>
						<span className="mx-1 h-6 w-px bg-border" />
						<div className="relative" data-pop>
							<ToolButton label="Pen width" expanded={open === "width"} onClick={() => toggle("width")}>
								{/* Dimmed while the eraser or highlighter is out: widths belong to the pen. */}
								<span className={`block rounded-full ${tool === "pen" ? "" : "opacity-45"}`} style={{ width: width * 2, height: width * 2, background: tool === "pen" ? glyphColor : "var(--foreground)" }} />
							</ToolButton>
							{open === "width" && (
								<div role="group" aria-label="Pen width" className="absolute bottom-full left-1/2 mb-2.5 flex -translate-x-1/2 gap-0.5 rounded-full border border-border bg-popover p-1 shadow-xl">
									{WIDTHS.map((w, i) => (
										// Widths belong to the pen, so picking one picks the pen back up.
										<ToolButton key={w} label={`${["Thin", "Medium", "Thick"][i]} pen`} active={width === w} onClick={() => { setWidth(w); setTool("pen"); close(); }}>
											<span className="block rounded-full" style={{ width: w * 2, height: w * 2, background: glyphColor }} />
										</ToolButton>
									))}
								</div>
							)}
						</div>
						<span className="mx-1 h-6 w-px bg-border" />
						<ToolButton label="Undo" disabled={!stacks?.undo} onClick={() => { close(); step(undo.current, redo.current); }}>
							<Undo2 className="size-5" />
						</ToolButton>
						<ToolButton label="Redo" disabled={!stacks?.redo} onClick={() => { close(); step(redo.current, undo.current); }}>
							<Redo2 className="size-5" />
						</ToolButton>
					</div>
				)}
			</div>

			{answer && (
				// Top-anchored so the on-screen keyboard never covers the buttons.
				<div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 px-4 pb-4" style={{ paddingTop: "calc(env(safe-area-inset-top) + 56px)" }}>
					<div role="dialog" aria-modal="true" aria-labelledby="answer-title" className="w-full max-w-2xl rounded-3xl border border-border bg-popover p-5 shadow-2xl">
						<h2 id="answer-title" className="text-lg font-medium">Your answer</h2>
						<p className="mt-1 text-sm text-muted-foreground">
							Fix anything the transcription misread. Your pages go along as images.
						</p>
						<textarea
							value={answer.text}
							onChange={(e) => setAnswer({ ...answer, text: e.target.value })}
							disabled={answer.busy !== null}
							placeholder={answer.busy === "transcribing" ? "Reading your handwriting…" : "Your answer"}
							className="mt-4 h-52 w-full resize-none rounded-2xl border border-border bg-background p-4 font-prose text-base leading-relaxed select-text"
						/>
						{answer.error && <p role="alert" className="mt-2 text-sm text-error">{answer.error}</p>}
						<div className="mt-4 flex items-center gap-2 font-ui text-sm">
							<button type="button" onClick={() => void transcribe()} disabled={answer.busy !== null} className="h-11 rounded-full border border-border px-4 active:bg-accent disabled:opacity-50">
								{answer.busy === "transcribing" ? "Transcribing…" : "Transcribe again"}
							</button>
							<span className="flex-1" />
							<button type="button" onClick={() => setAnswer(null)} disabled={answer.busy === "sending"} className="h-11 rounded-full px-4 text-muted-foreground active:bg-accent disabled:opacity-50">
								Cancel
							</button>
							<button
								type="button"
								onClick={() => void send()}
								disabled={answer.busy !== null || !answer.text.trim()}
								className="h-11 rounded-full bg-foreground px-5 font-medium text-background disabled:opacity-50"
							>
								{answer.busy === "sending" ? "Sending…" : "Send answer"}
							</button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}

function Centered({ children }: { children: React.ReactNode }) {
	return <div className="flex h-full min-h-60 flex-col items-center justify-center p-6 text-center">{children}</div>;
}

/** An ink dot. The light edge keeps dark inks visible on the dark pill. */
function Swatch({ color, size }: { color: string; size: number }) {
	return <span className="block rounded-full" style={{ width: size, height: size, background: color, boxShadow: "0 0 0 2px #ffffffb3" }} />;
}

/** A round button in the floating tool pill (44px touch target).
 *  `remembered` marks the pen colour that comes back after the eraser or highlighter. */
function ToolButton({
	label, active, remembered, expanded, disabled, onClick, children,
}: { label: string; active?: boolean; remembered?: boolean; expanded?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onClick}
			{...(expanded === undefined ? { "aria-pressed": active ?? false } : { "aria-expanded": expanded })}
			className={`relative flex size-11 max-sm:size-[8.5vw] items-center justify-center rounded-full disabled:opacity-30 ${
				active ? "bg-accent ring-2 ring-foreground/70 ring-inset"
					: expanded ? "bg-accent"
						: "active:bg-accent"}`}
		>
			{children}
			{remembered && <span className="absolute bottom-0.5 size-1 rounded-full bg-foreground" />}
		</button>
	);
}

/** An icon button in the top bar: a 44px target around a 36px highlight. */
function BarButton({
	label, active, expanded, disabled, onClick, children,
}: { label: string; active?: boolean; expanded?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={onClick}
			{...(expanded === undefined ? {} : { "aria-expanded": expanded })}
			className="group flex size-11 items-center justify-center text-foreground disabled:opacity-30 max-[370px]:w-9"
		>
			<span className={`flex size-9 items-center justify-center rounded-lg ${active ? "bg-accent" : "group-active:bg-accent"}`}>{children}</span>
		</button>
	);
}

function MenuItem({
	icon, checked, destructive, disabled, onClick, children,
}: { icon: React.ReactNode; checked?: boolean; destructive?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-pressed={checked}
			disabled={disabled}
			onClick={onClick}
			className={`flex h-12 w-full items-center gap-3 rounded-xl px-3 text-left active:bg-accent disabled:opacity-40 ${destructive ? "text-error" : ""}`}
		>
			{icon}
			{children}
		</button>
	);
}

/** The writing surface (see sheet.ts for how it draws and
 *  what each pointer does). This component only carries props to the engine. */
function InkSurface({
	fixed, pageId, views, fitRequest, strokes, tool, color, width, fingerDraws, keyboard, onChange, avoid, onCrowded,
}: {
	fixed: boolean;
	pageId: string;
	/** Where each sheet was last looked at; kept by the caller across page switches. */
	views: React.RefObject<Map<string, SheetView>>;
	/** Changes when the sheet should zoom out to all its ink. */
	fitRequest: number;
	strokes: Stroke[];
	tool: InkTool | "eraser";
	color: string;
	width: number;
	fingerDraws: boolean;
	keyboard: number;
	onChange: (strokes: Stroke[], recordUndo: boolean) => void;
	/** Floating chrome over the page; `onCrowded` says when a stroke runs close to it. */
	avoid: React.RefObject<HTMLElement | null>;
	onCrowded: (crowded: boolean) => void;
}) {
	const wrap = useRef<HTMLDivElement>(null);
	const tiles = useRef<HTMLDivElement>(null);
	const live = useRef<HTMLCanvasElement>(null);
	const sheet = useRef<Sheet | null>(null);
	const fitted = useRef(fitRequest);
	const crowded = useRef(false);
	const latest = useRef({ onChange, onCrowded });

	useEffect(() => { latest.current = { onChange, onCrowded }; }, [onChange, onCrowded]);

	useEffect(() => {
		const crowd = (at: { clientX: number; clientY: number } | null) => {
			const r = at && avoid.current?.getBoundingClientRect();
			const near = !!r && !!at && at.clientX > r.left - CROWD_MARGIN && at.clientX < r.right + CROWD_MARGIN && at.clientY > r.top - CROWD_MARGIN && at.clientY < r.bottom + CROWD_MARGIN;
			if (near === crowded.current) return;
			crowded.current = near;
			latest.current.onCrowded(near);
		};
		const remembered = views.current;
		const engine = new Sheet({
			fixed,
			wrap: wrap.current!,
			tiles: tiles.current!,
			live: live.current!,
			view: remembered.get(pageId) ?? null,
			onStrokes: (next, recordUndo) => latest.current.onChange(next, recordUndo),
			onView: (view) => { remembered.set(pageId, view); },
			onPointer: crowd,
		});
		sheet.current = engine;
		return () => {
			engine.destroy();
			sheet.current = null;
			// A page switched away mid-stroke must not leave the tool pill faded.
			crowd(null);
		};
	}, [fixed, pageId, views, avoid]);

	useEffect(() => { sheet.current?.setStrokes(strokes); }, [strokes]);
	useEffect(() => { sheet.current?.setBrush({ tool, color, width, fingerDraws }); }, [tool, color, width, fingerDraws]);
	useEffect(() => { sheet.current?.setKeyboard(keyboard); }, [keyboard]);
	useEffect(() => {
		if (fitRequest === fitted.current) return;
		fitted.current = fitRequest;
		sheet.current?.fit();
	}, [fitRequest]);

	return (
		<div ref={wrap} className="absolute inset-0 overflow-hidden bg-white" style={{ touchAction: "none" }}>
			<div ref={tiles} className="pointer-events-none absolute inset-0" />
			<canvas ref={live} className="pointer-events-none absolute inset-0 size-full" />
		</div>
	);
}
