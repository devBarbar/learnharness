/**
 * NotebookStore — the fs adapter for iPad companion notebooks (one
 * directory per chat under data/notebooks/<chatId>/):
 *
 *   notebook.json                         page list + versions (NotebookRecord)
 *   <pageId>-p<col>_<row>.strokes.json    a sheet part's CURRENT ink (iPad reload)
 *   <pageId>-v<version>-<n>.png           one immutable picture of a sheet
 *   <pageId>-v<version>.<ext>             a photo's (or a pre-sheet ink page's) picture
 *   <pageId>.strokes.json                 a pre-sheet ink page's ink
 *   <pageId>-p<col>_<row>-v<version>.png  a grid part's picture (sheets of 2026-12-08)
 *
 * An ink page is an endless sheet. Its strokes are stored part by part (a
 * stroke with the part its first point lies in), and a save names only the
 * parts it touched. Its pictures follow the ink instead: a save lists them
 * all and carries the bytes of those that changed. A pre-sheet ink page,
 * and a sheet whose grid parts were its pictures, take this shape on their
 * next save.
 *
 * A snapshot that was attached to an answer is never rewritten or deleted
 * by a later edit (the answer's record names it). Superseded snapshots
 * that were never sent are pruned on the next save. Same idioms as the
 * chat store: sync fs, id-guarded paths, tab-indented JSON.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { fileStatKey, globalCache, type StatCacheEntry } from "./fs-cache.ts";
import {
	isGridPicture,
	isNotebookFileName,
	isNotebookPageId,
	isNotebookPart,
	isNotebookPartIndex,
	isNotebookPicture,
	NOTEBOOK_PICTURE_LIMIT,
	notebookFileName,
	notebookPartFileName,
	notebookPictureFileName,
	type Chapter,
	type ChapterTarget,
	type NotebookAttachment,
	type NotebookPage,
	type NotebookPageKind,
	type NotebookPicture,
	type NotebookRecord,
} from "../core/contracts/notebook.ts";

/** One rendered snapshot's size ceiling (decoded bytes). */
export const MAX_NOTEBOOK_IMAGE_BYTES = 8 * 1024 * 1024;
/** The stroke-state ceiling of one sheet part or pre-sheet page (bytes of JSON). */
export const MAX_NOTEBOOK_STROKES_BYTES = 4 * 1024 * 1024;
/** Pages per notebook. */
export const MAX_NOTEBOOK_PAGES = 100;
/** Parts holding strokes, per sheet. */
export const MAX_NOTEBOOK_PARTS = 400;

const CHAT_ID = /^[A-Za-z0-9_-]+$/;

export class NotebookStoreError extends Error {}

function root(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "notebooks");
}

function chatDir(chatId: string): string {
	if (!CHAT_ID.test(chatId)) throw new NotebookStoreError(`Invalid chat id: ${chatId}`);
	return path.join(/* turbopackIgnore: true */ root(), chatId);
}

function recordFile(chatId: string): string {
	return path.join(/* turbopackIgnore: true */ chatDir(chatId), "notebook.json");
}

function strokesFile(chatId: string, pageId: string): string {
	if (!isNotebookPageId(pageId)) throw new NotebookStoreError(`Invalid page id: ${pageId}`);
	return path.join(/* turbopackIgnore: true */ chatDir(chatId), `${pageId}.strokes.json`);
}

function partStrokesFile(chatId: string, pageId: string, col: number, row: number): string {
	if (!isNotebookPageId(pageId)) throw new NotebookStoreError(`Invalid page id: ${pageId}`);
	if (!isNotebookPartIndex(col) || !isNotebookPartIndex(row)) throw new NotebookStoreError("Invalid sheet part.");
	return path.join(/* turbopackIgnore: true */ chatDir(chatId), `${pageId}-p${col}_${row}.strokes.json`);
}

function imageFile(chatId: string, file: string): string {
	if (!isNotebookFileName(file)) throw new NotebookStoreError(`Invalid notebook file: ${file}`);
	return path.join(/* turbopackIgnore: true */ chatDir(chatId), file);
}

function writeAtomic(file: string, data: string | Buffer): void {
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, data);
	fs.renameSync(tmp, file);
}

function unlinkQuietly(file: string): void {
	try { fs.unlinkSync(file); }
	catch { /* already gone */ }
}

function changed(picture: { version: number; sentVersion: number }): boolean {
	return picture.version > picture.sentVersion;
}

function read(chatId: string): NotebookRecord | null {
	const file = recordFile(chatId);
	const cache = globalCache<Map<string, StatCacheEntry<NotebookRecord>>>("notebooks", () => new Map());
	const statKey = fileStatKey(file);
	if (statKey !== null) {
		const hit = cache.get(file);
		if (hit && hit.statKey === statKey) return structuredClone(hit.value);
	}
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			cache.delete(file);
			return null;
		}
		throw err;
	}
	const parsed = JSON.parse(raw) as NotebookRecord;
	const pages = Array.isArray(parsed.pages) ? parsed.pages.filter((p) => isNotebookPageId(p?.id)) : [];
	const record: NotebookRecord = {
		chatId,
		pages: pages.map((p) => ({
			...p,
			...(Array.isArray(p.parts) ? { parts: p.parts.filter(isNotebookPart) } : {}),
			...(Array.isArray(p.pictures) ? { pictures: p.pictures.filter(isNotebookPicture) } : {}),
		})),
	};
	if (statKey !== null) cache.set(file, { statKey, value: record });
	return structuredClone(record);
}

function write(record: NotebookRecord): void {
	fs.mkdirSync(chatDir(record.chatId), { recursive: true });
	const file = recordFile(record.chatId);
	writeAtomic(file, JSON.stringify(record, null, "\t"));
	const cache = globalCache<Map<string, StatCacheEntry<NotebookRecord>>>("notebooks", () => new Map());
	const nextKey = fileStatKey(file);
	if (nextKey !== null) cache.set(file, { statKey: nextKey, value: structuredClone(record) });
	else cache.delete(file);
}

/** Append in the same synchronous transaction that allocates the page.
 * Keep global attachment order independent of the book's facing pages. */
function appendPage(record: NotebookRecord, page: NotebookPage, target?: ChapterTarget) {
	if (typeof target === "string") {
		const last = record.pages.findLast(p => p.chapter?.id === target)?.chapter;
		if (!last) throw new NotebookStoreError("This chapter no longer exists. Reopen Contents.");
		page.chapter = { ...last, number: last.number + 1 };
	} else if (target) {
		page.chapter = { id: page.id, title: target.title.trim(), color: target.color, number: 1 };
	}
	record.pages.push(page);
}

/** Name the chapter that starts at this page. On a later page a new chapter
 *  starts, and the pages after it move along. Without a name, the chapter
 *  joins the one before it; the first one stays, unnamed. The record is
 *  left in book order (chapter by chapter), which a page added to an
 *  earlier chapter may have broken. */
function nameChapter(chatId: string, pageId: string, { title, color }: Omit<Chapter, "id">): void {
	const record = read(chatId);
	const page = record?.pages.find((p) => p.id === pageId);
	if (!record || !page?.chapter) throw new NotebookStoreError("This page no longer exists. Reopen the notebook.");
	const byId = new Map<string, NotebookPage[]>();
	for (const p of record.pages) byId.set(p.chapter?.id ?? "", [...(byId.get(p.chapter?.id ?? "") ?? []), p]);
	const chapters = [...byId.values()];
	const at = chapters.findIndex((pages) => pages.includes(page));
	const [first, rest] = [chapters[at]!.slice(0, chapters[at]!.indexOf(page)), chapters[at]!.slice(chapters[at]!.indexOf(page))];
	const before = first.length ? undefined : chapters[at - 1]?.at(-1)?.chapter;
	const name = title.trim().replace(/\s+/g, " ");
	if (!name && first.length) return;
	const chapter = !name && before ? before : { id: first.length ? pageId : page.chapter.id, title: name, color };
	// Numbers keep their gaps: a deleted page never shifts its neighbors.
	const shift = !name && before ? before.number : first.length ? 1 - page.chapter.number : 0;
	for (const p of rest) p.chapter = { ...chapter, number: p.chapter!.number + shift };
	record.pages = [...chapters.slice(0, at), first, rest, ...chapters.slice(at + 1)].flat();
	write(record);
}

export interface SavePageInput {
	chapter?: ChapterTarget;
	pageId: string;
	kind: NotebookPageKind;
	hasContent: boolean;
	image: Buffer;
	ext: "png" | "jpg";
	/** Ink only: the vector state the iPad reloads. */
	strokes?: string;
	/** Optimistic concurrency: the version the client last saw (absent = new page). */
	baseVersion?: number;
	/** The question that was open while this was written. */
	question?: string;
}

/** Save a page's new state: bumps the version, writes the snapshot, prunes
 *  the superseded never-sent snapshot. A page that does not exist yet is
 *  appended. Returns the updated page. */
function savePage(chatId: string, input: SavePageInput): NotebookPage {
	if (!isNotebookPageId(input.pageId)) throw new NotebookStoreError(`Invalid page id: ${input.pageId}`);
	if (input.image.length === 0 || input.image.length > MAX_NOTEBOOK_IMAGE_BYTES) {
		throw new NotebookStoreError("Notebook image is empty or too large.");
	}
	if (input.strokes !== undefined && Buffer.byteLength(input.strokes) > MAX_NOTEBOOK_STROKES_BYTES) {
		throw new NotebookStoreError("Notebook page is too large.");
	}
	const record = read(chatId) ?? { chatId, pages: [] };
	let page = record.pages.find((p) => p.id === input.pageId);
	if (!page) {
		if (record.pages.length >= MAX_NOTEBOOK_PAGES) throw new NotebookStoreError("This notebook has too many pages.");
		page = { id: input.pageId, kind: input.kind, version: 0, sentVersion: 0, hasContent: false, ext: input.ext, updatedAt: "" };
		appendPage(record, page, input.chapter);
	} else if (page.kind !== input.kind) {
		throw new NotebookStoreError("A page cannot change kind.");
	} else if (page.parts) {
		// An iPad still running the pre-sheet notebook: its whole-page save would orphan the parts.
		throw new NotebookStoreError("The notebook was updated. Close it on the iPad and open it again.");
	}
	const previous = { version: page.version, ext: page.ext };
	page.version += 1;
	page.ext = input.ext;
	page.hasContent = input.hasContent;
	page.updatedAt = new Date().toISOString();
	page.question = input.question;
	fs.mkdirSync(chatDir(chatId), { recursive: true });
	writeAtomic(imageFile(chatId, notebookFileName(page.id, page.version, page.ext)), input.image);
	if (input.strokes !== undefined) writeAtomic(strokesFile(chatId, page.id), input.strokes);
	write(record);
	// The superseded snapshot goes only if no answer ever referenced it.
	if (previous.version > 0 && previous.version > page.sentVersion) {
		try { fs.unlinkSync(imageFile(chatId, notebookFileName(page.id, previous.version, previous.ext))); }
		catch { /* already gone */ }
	}
	return { ...page };
}

export interface SaveSheetPart {
	col: number;
	row: number;
	/** The strokes now stored with this part, or null when it holds none. */
	strokes: string | null;
}

export interface SaveSheetPicture {
	x: number;
	y: number;
	width: number;
	height: number;
	/** The picture (PNG), or null when it is the one already stored for this rectangle. */
	image: Buffer | null;
}

export interface SaveSheetInput {
	chapter?: ChapterTarget;
	pageId: string;
	hasContent: boolean;
	/** The parts of the storage grid this save touched. */
	parts: SaveSheetPart[];
	/** Every picture of the sheet, in reading order. */
	pictures: SaveSheetPicture[];
	/** The question that was open while this was written. */
	question?: string;
	/** True when `parts` is the whole sheet: every other part is dropped. A
	 *  pre-sheet page can only be converted by such a save, so none of its
	 *  ink is lost. */
	full?: boolean;
}

/** Save a sheet: the strokes of the touched parts, and its pictures. The
 *  page version always moves; a picture's version moves only when its
 *  rectangle or its bytes changed, so an unchanged picture is never sent
 *  again. A page that does not exist yet is appended; a pre-sheet ink page
 *  becomes a sheet. Returns the updated page. */
function saveSheet(chatId: string, input: SaveSheetInput): NotebookPage {
	if (!isNotebookPageId(input.pageId)) throw new NotebookStoreError(`Invalid page id: ${input.pageId}`);
	const named = new Set<string>();
	for (const part of input.parts) {
		if (!isNotebookPartIndex(part.col) || !isNotebookPartIndex(part.row)) throw new NotebookStoreError("Invalid sheet part.");
		const key = `${part.col}_${part.row}`;
		if (named.has(key)) throw new NotebookStoreError("A sheet part was sent twice.");
		named.add(key);
		if (part.strokes && Buffer.byteLength(part.strokes) > MAX_NOTEBOOK_STROKES_BYTES) {
			throw new NotebookStoreError("Notebook page is too large.");
		}
	}
	if (input.pictures.length > NOTEBOOK_PICTURE_LIMIT) throw new NotebookStoreError("This sheet is full. Continue on a new page.");
	for (const picture of input.pictures) {
		const whole = [picture.x, picture.y, picture.width, picture.height].every(Number.isSafeInteger);
		if (!whole || picture.width <= 0 || picture.height <= 0) throw new NotebookStoreError("Invalid sheet picture.");
		if (picture.image && (picture.image.length === 0 || picture.image.length > MAX_NOTEBOOK_IMAGE_BYTES)) {
			throw new NotebookStoreError("Notebook image is empty or too large.");
		}
	}
	const record = read(chatId) ?? { chatId, pages: [] };
	let page = record.pages.find((p) => p.id === input.pageId);
	if (!page) {
		if (record.pages.length >= MAX_NOTEBOOK_PAGES) throw new NotebookStoreError("This notebook has too many pages.");
		page = { id: input.pageId, kind: "ink", version: 0, sentVersion: 0, hasContent: false, ext: "png", updatedAt: "", parts: [], pictures: [] };
		appendPage(record, page, input.chapter);
	} else if (page.kind !== "ink") {
		throw new NotebookStoreError("A page cannot change kind.");
	}
	const { id } = page;
	const presheet = page.parts ? null : { version: page.version, sentVersion: page.sentVersion, ext: page.ext };
	if (presheet && presheet.version > 0 && !input.full) {
		throw new NotebookStoreError("The notebook was updated. Close it on the iPad and open it again.");
	}

	// Decide everything before the first write, so a refused save changes nothing.
	const stale: string[] = [];
	const before = page.parts ?? [];
	const cells = new Map<string, { col: number; row: number }>();
	if (!input.full) for (const p of before) cells.set(`${p.col}_${p.row}`, { col: p.col, row: p.row });
	for (const part of input.parts) {
		if (part.strokes) cells.set(`${part.col}_${part.row}`, { col: part.col, row: part.row });
		else cells.delete(`${part.col}_${part.row}`);
	}
	if (cells.size > MAX_NOTEBOOK_PARTS) throw new NotebookStoreError("This sheet is full. Continue on a new page.");
	for (const p of before) {
		if (!cells.has(`${p.col}_${p.row}`)) stale.push(partStrokesFile(chatId, id, p.col, p.row));
		// A grid part that was a picture: its place is taken by the sheet's pictures.
		if (!page.pictures && isGridPicture(p) && changed(p)) stale.push(imageFile(chatId, notebookPartFileName(id, p.col, p.row, p.version)));
	}
	for (const part of input.parts) if (!part.strokes) stale.push(partStrokesFile(chatId, id, part.col, part.row));

	const version = page.version + 1;
	const held = [...(page.pictures ?? [])];
	const fresh: Array<{ file: string; image: Buffer }> = [];
	const pictures = input.pictures.map((next, k): NotebookPicture => {
		const at = held.findIndex((p) => p.x === next.x && p.y === next.y && p.width === next.width && p.height === next.height);
		const old = at >= 0 ? held[at]! : null;
		if (!next.image) {
			if (!old) throw new NotebookStoreError("A picture of this sheet is missing. It is sent again with your next stroke.");
			held.splice(at, 1);
			return old;
		}
		if (old) {
			let same = false;
			try { same = fs.readFileSync(imageFile(chatId, old.file)).equals(next.image); }
			catch { /* the picture is gone: write it again */ }
			if (same) {
				held.splice(at, 1);
				return old;
			}
		}
		const file = notebookPictureFileName(id, version, k + 1);
		fresh.push({ file, image: next.image });
		return { x: next.x, y: next.y, width: next.width, height: next.height, file, version, sentVersion: 0 };
	});
	// What is left was replaced or erased; it stays only if an answer showed it.
	for (const picture of held) if (changed(picture)) stale.push(imageFile(chatId, picture.file));

	fs.mkdirSync(chatDir(chatId), { recursive: true });
	for (const part of input.parts) if (part.strokes) writeAtomic(partStrokesFile(chatId, id, part.col, part.row), part.strokes);
	for (const { file, image } of fresh) writeAtomic(imageFile(chatId, file), image);
	page.version = version;
	page.parts = [...cells.values()];
	page.pictures = pictures;
	page.ext = "png";
	page.hasContent = input.hasContent;
	page.updatedAt = new Date().toISOString();
	page.question = input.question;
	if (!pictures.some(changed)) page.sentVersion = version;
	write(record);
	// Only now, with the record written, do superseded files go.
	if (presheet) {
		stale.push(strokesFile(chatId, id));
		if (presheet.version > presheet.sentVersion) stale.push(imageFile(chatId, notebookFileName(id, presheet.version, presheet.ext)));
	}
	for (const file of stale) unlinkQuietly(file);
	return { ...page };
}

/** Remove a page from the notebook. Snapshots an answer referenced stay. */
function deletePage(chatId: string, pageId: string): boolean {
	const record = read(chatId);
	const page = record?.pages.find((p) => p.id === pageId);
	if (!record || !page) return false;
	record.pages = record.pages.filter((p) => p.id !== pageId);
	write(record);
	unlinkPageFiles(chatId, page);
	return true;
}

/** Remove every page but one (`keepPageId`, which need not be stored yet)
 *  in one record write. Snapshots an answer referenced stay. Returns how
 *  many pages went. */
function deletePagesExcept(chatId: string, keepPageId: string): number {
	if (!isNotebookPageId(keepPageId)) throw new NotebookStoreError(`Invalid page id: ${keepPageId}`);
	const record = read(chatId);
	if (!record) return 0;
	const gone = record.pages.filter((p) => p.id !== keepPageId);
	if (gone.length === 0) return 0;
	record.pages = record.pages.filter((p) => p.id === keepPageId);
	write(record);
	for (const page of gone) unlinkPageFiles(chatId, page);
	return gone.length;
}

/** A removed page's files, except snapshots an answer referenced. */
function unlinkPageFiles(chatId: string, page: NotebookPage): void {
	if (page.parts) {
		for (const part of page.parts) {
			if (isGridPicture(part) && changed(part)) unlinkQuietly(imageFile(chatId, notebookPartFileName(page.id, part.col, part.row, part.version)));
			unlinkQuietly(partStrokesFile(chatId, page.id, part.col, part.row));
		}
		for (const picture of page.pictures ?? []) if (changed(picture)) unlinkQuietly(imageFile(chatId, picture.file));
		return;
	}
	if (page.version > page.sentVersion) unlinkQuietly(imageFile(chatId, notebookFileName(page.id, page.version, page.ext)));
	unlinkQuietly(strokesFile(chatId, page.id)); // photo pages have none
}

function readFile(file: string): string | null {
	try {
		return fs.readFileSync(file, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
}

/** A pre-sheet ink page's strokes. */
function readStrokes(chatId: string, pageId: string): string | null {
	return readFile(strokesFile(chatId, pageId));
}

/** A sheet's strokes, one JSON document per part that stores any. */
function readSheetStrokes(chatId: string, pageId: string): string[] {
	const page = read(chatId)?.pages.find((p) => p.id === pageId);
	const out: string[] = [];
	for (const part of page?.parts ?? []) {
		const strokes = readFile(partStrokesFile(chatId, pageId, part.col, part.row));
		if (strokes) out.push(strokes);
	}
	return out;
}

function readImage(chatId: string, file: string): Buffer | null {
	try {
		return fs.readFileSync(imageFile(chatId, file));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
}

/** Record that these versions were attached to an answer: they are no
 *  longer "changed", and their snapshots become permanent. */
function markSent(chatId: string, attachments: readonly NotebookAttachment[]): void {
	if (attachments.length === 0) return;
	const record = read(chatId);
	if (!record) return;
	for (const a of attachments) {
		const page = record.pages.find((p) => p.id === a.pageId);
		if (!page) continue;
		if (!page.parts) {
			if (!a.part && !a.picture && a.version > page.sentVersion) page.sentVersion = a.version;
			continue;
		}
		if (page.pictures) {
			// A picture drawn again since this answer was stamped has another file, and stays changed.
			const picture = page.pictures.find((p) => p.file === a.file);
			if (picture) picture.sentVersion = picture.version;
			if (!page.pictures.some(changed)) page.sentVersion = page.version;
			continue;
		}
		const grid = page.parts.filter(isGridPicture);
		const part = a.part && grid.find((p) => p.col === a.part!.col && p.row === a.part!.row);
		if (part && a.version > part.sentVersion) part.sentVersion = Math.min(a.version, part.version);
		// A part saved again since this answer was stamped keeps the page changed.
		if (!grid.some(changed)) page.sentVersion = page.version;
	}
	write(record);
}

export const notebookStore = { read, savePage, saveSheet, nameChapter, deletePage, deletePagesExcept, readStrokes, readSheetStrokes, readImage, markSent };
export type NotebookStore = typeof notebookStore;
