/**
 * NotebookStore — the fs adapter for iPad companion notebooks (one
 * directory per chat under data/notebooks/<chatId>/):
 *
 *   notebook.json                         page list + versions (NotebookRecord)
 *   <pageId>-p<col>_<row>.strokes.json    a sheet part's CURRENT ink (iPad reload)
 *   <pageId>-p<col>_<row>-v<version>.png  a sheet part's immutable picture per version
 *   <pageId>-v<version>.<ext>             a photo's (or a pre-sheet ink page's) picture
 *   <pageId>.strokes.json                 a pre-sheet ink page's ink
 *
 * An ink page is an endless sheet stored part by part: a save names only
 * the parts it touched. A stroke is stored with the part its first point
 * lies in. A pre-sheet ink page becomes a sheet on its next save.
 *
 * A snapshot that was attached to an answer is never rewritten or deleted
 * by a later edit (the answer's record names it). Superseded snapshots
 * that were never sent are pruned on the next save. Same idioms as the
 * chat store: sync fs, id-guarded paths, tab-indented JSON.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import {
	isNotebookFileName,
	isNotebookPageId,
	isNotebookPart,
	isNotebookPartIndex,
	notebookFileName,
	notebookPartFileName,
	type NotebookAttachment,
	type NotebookPage,
	type NotebookPageKind,
	type NotebookPart,
	type NotebookRecord,
} from "../core/contracts/notebook.ts";

/** One rendered snapshot's size ceiling (decoded bytes). */
export const MAX_NOTEBOOK_IMAGE_BYTES = 8 * 1024 * 1024;
/** The stroke-state ceiling of one sheet part or pre-sheet page (bytes of JSON). */
export const MAX_NOTEBOOK_STROKES_BYTES = 4 * 1024 * 1024;
/** Pages per notebook. */
export const MAX_NOTEBOOK_PAGES = 100;
/** Inked parts per sheet. */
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

function partChanged(part: NotebookPart): boolean {
	return part.version > part.sentVersion;
}

function read(chatId: string): NotebookRecord | null {
	let raw: string;
	try {
		raw = fs.readFileSync(recordFile(chatId), "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw err;
	}
	const parsed = JSON.parse(raw) as NotebookRecord;
	const pages = Array.isArray(parsed.pages) ? parsed.pages.filter((p) => isNotebookPageId(p?.id)) : [];
	return {
		chatId,
		pages: pages.map((p) => Array.isArray(p.parts) ? { ...p, parts: p.parts.filter(isNotebookPart) } : p),
	};
}

function write(record: NotebookRecord): void {
	fs.mkdirSync(chatDir(record.chatId), { recursive: true });
	writeAtomic(recordFile(record.chatId), JSON.stringify(record, null, "\t"));
}

export interface SavePageInput {
	pageId: string;
	kind: NotebookPageKind;
	hasContent: boolean;
	image: Buffer;
	ext: "png" | "jpg";
	/** Ink only: the vector state the iPad reloads. */
	strokes?: string;
	/** Optimistic concurrency: the version the client last saw (absent = new page). */
	baseVersion?: number;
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
		record.pages.push(page);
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
	/** The part's picture (PNG), or null when the part is now blank. */
	image: Buffer | null;
	/** The strokes stored with this part (absent or null: none). */
	strokes?: string | null;
}

export interface SaveSheetInput {
	pageId: string;
	hasContent: boolean;
	/** The parts this save touched. */
	parts: SaveSheetPart[];
	/** True when `parts` is the whole sheet: every other part is dropped. A
	 *  pre-sheet page can only be converted by such a save, so none of its
	 *  ink is lost. */
	full?: boolean;
}

/** Save the touched parts of a sheet. The page version always moves; a
 *  part's version moves only when its picture really changed, so unchanged
 *  parts are never sent again. A page that does not exist yet is appended;
 *  a pre-sheet ink page becomes a sheet. Returns the updated page. */
function saveSheet(chatId: string, input: SaveSheetInput): NotebookPage {
	if (!isNotebookPageId(input.pageId)) throw new NotebookStoreError(`Invalid page id: ${input.pageId}`);
	const seen = new Set<string>();
	for (const part of input.parts) {
		if (!isNotebookPartIndex(part.col) || !isNotebookPartIndex(part.row)) throw new NotebookStoreError("Invalid sheet part.");
		const key = `${part.col}_${part.row}`;
		if (seen.has(key)) throw new NotebookStoreError("A sheet part was sent twice.");
		seen.add(key);
		if (part.image && (part.image.length === 0 || part.image.length > MAX_NOTEBOOK_IMAGE_BYTES)) {
			throw new NotebookStoreError("Notebook image is empty or too large.");
		}
		if (part.strokes && Buffer.byteLength(part.strokes) > MAX_NOTEBOOK_STROKES_BYTES) {
			throw new NotebookStoreError("Notebook page is too large.");
		}
	}
	const record = read(chatId) ?? { chatId, pages: [] };
	let page = record.pages.find((p) => p.id === input.pageId);
	if (!page) {
		if (record.pages.length >= MAX_NOTEBOOK_PAGES) throw new NotebookStoreError("This notebook has too many pages.");
		page = { id: input.pageId, kind: "ink", version: 0, sentVersion: 0, hasContent: false, ext: "png", updatedAt: "", parts: [] };
		record.pages.push(page);
	} else if (page.kind !== "ink") {
		throw new NotebookStoreError("A page cannot change kind.");
	}
	const presheet = page.parts ? null : { version: page.version, sentVersion: page.sentVersion, ext: page.ext };
	if (presheet && presheet.version > 0 && !input.full) {
		throw new NotebookStoreError("The notebook was updated. Close it on the iPad and open it again.");
	}
	const before = page.parts ?? [];
	const touched = input.full
		? [...input.parts, ...before.filter((p) => !seen.has(`${p.col}_${p.row}`)).map((p) => ({ col: p.col, row: p.row, image: null }))]
		: input.parts;
	const inked = new Set(before.map((p) => `${p.col}_${p.row}`));
	for (const part of touched) {
		if (part.image) inked.add(`${part.col}_${part.row}`);
		else inked.delete(`${part.col}_${part.row}`);
	}
	if (inked.size > MAX_NOTEBOOK_PARTS) throw new NotebookStoreError("This sheet is full. Continue on a new page.");

	page.version += 1;
	fs.mkdirSync(chatDir(chatId), { recursive: true });
	const parts = [...before];
	const stale: string[] = [];
	for (const next of touched as SaveSheetPart[]) {
		const at = parts.findIndex((p) => p.col === next.col && p.row === next.row);
		const part = at >= 0 ? parts[at] : undefined;
		const current = part ? imageFile(chatId, notebookPartFileName(page.id, part.col, part.row, part.version)) : null;
		const strokes = partStrokesFile(chatId, page.id, next.col, next.row);
		if (!next.image) {
			if (part) {
				parts.splice(at, 1);
				if (partChanged(part)) stale.push(current!);
			}
			stale.push(strokes);
			continue;
		}
		if (next.strokes) writeAtomic(strokes, next.strokes);
		else stale.push(strokes);
		if (part) {
			let same = false;
			try { same = fs.readFileSync(current!).equals(next.image); }
			catch { /* the picture is gone: write it again */ }
			if (same) continue;
			if (partChanged(part)) stale.push(current!);
			part.version = page.version;
		} else {
			parts.push({ col: next.col, row: next.row, version: page.version, sentVersion: 0 });
		}
		writeAtomic(imageFile(chatId, notebookPartFileName(page.id, next.col, next.row, page.version)), next.image);
	}
	page.parts = parts;
	page.ext = "png";
	page.hasContent = input.hasContent;
	page.updatedAt = new Date().toISOString();
	if (!parts.some(partChanged)) page.sentVersion = page.version;
	write(record);
	// Only now, with the record written, do superseded files go.
	if (presheet) {
		stale.push(strokesFile(chatId, page.id));
		if (presheet.version > presheet.sentVersion) stale.push(imageFile(chatId, notebookFileName(page.id, presheet.version, presheet.ext)));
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
	if (page.parts) {
		for (const part of page.parts) {
			if (partChanged(part)) unlinkQuietly(imageFile(chatId, notebookPartFileName(page.id, part.col, part.row, part.version)));
			unlinkQuietly(partStrokesFile(chatId, page.id, part.col, part.row));
		}
		return true;
	}
	if (page.version > page.sentVersion) unlinkQuietly(imageFile(chatId, notebookFileName(page.id, page.version, page.ext)));
	unlinkQuietly(strokesFile(chatId, pageId)); // photo pages have none
	return true;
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
			if (!a.part && a.version > page.sentVersion) page.sentVersion = a.version;
			continue;
		}
		const part = a.part && page.parts.find((p) => p.col === a.part!.col && p.row === a.part!.row);
		if (part && a.version > part.sentVersion) part.sentVersion = Math.min(a.version, part.version);
		// A part saved again since this answer was stamped keeps the page changed.
		if (!page.parts.some(partChanged)) page.sentVersion = page.version;
	}
	write(record);
}

export const notebookStore = { read, savePage, saveSheet, deletePage, readStrokes, readSheetStrokes, readImage, markSent };
export type NotebookStore = typeof notebookStore;
