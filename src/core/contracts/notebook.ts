/**
 * THE iPAD NOTEBOOK CONTRACT (companion feature). A session's notebook is
 * the learner's always-on scratch surface on a paired iPad: ink pages and
 * camera photos. Every learner ANSWER (question answers and practice
 * thinking — never plain composer text) carries what CHANGED since the
 * previous answer, as images the model reads directly.
 *
 * Ink pages use sheet storage, including fixed chapter pages. It reaches the model as PICTURES that
 * follow the ink: one of the whole sheet, or several (cut through blank
 * paper) once the sheet is very large, of which only the changed ones are
 * sent. Its strokes are stored in a grid of page-sized PARTS, which the
 * model never sees. Two older shapes are still read: a page saved before
 * sheets existed (no parts, sent whole), and a sheet saved on 2026-12-08,
 * whose parts were themselves the pictures. Both take the current shape on
 * their next save.
 *
 * The record stores REFERENCES (NotebookAttachment), never image bytes:
 * the chat JSON and the browser stream stay small, and the bytes are read
 * only at the model-facing seam (toLlmMessages + an injected resolver).
 * Attachment files are immutable per version, so a later edit never
 * rewrites what an earlier answer showed the model.
 *
 * Pure: no IO. The fs adapter lives in src/store/notebooks.ts.
 */

export type NotebookPageKind = "ink" | "photo";

/** One part of a sheet's storage grid that holds strokes (columns run
 *  right, rows run down, any sign). */
export interface NotebookPart {
	col: number;
	row: number;
	/** Only on a sheet saved on 2026-12-08, whose parts were its pictures:
	 *  the page version at which this part's picture last changed. */
	version?: number;
	/** Only there too: the version last attached to an answer (0 = never sent). */
	sentVersion?: number;
}

/** One picture of a sheet: the rectangle it shows (logical sheet units)
 *  and its own versions. */
export interface NotebookPicture {
	x: number;
	y: number;
	width: number;
	height: number;
	/** `<pageId>-v<version>-<n>.png` — validated by isNotebookFileName. */
	file: string;
	/** The page version at which this picture was drawn. */
	version: number;
	/** The version last attached to an answer (0 = never sent). */
	sentVersion: number;
}

const CHAPTER_COLORS = ["Blue", "Green", "Amber", "Rose", "Violet", "Teal"] as const;

export interface Chapter {
	id: string;
	/** Empty until the learner names the chapter. */
	title: string;
	color: typeof CHAPTER_COLORS[number];
}

/** The first page gives a chapter its ID. Later pages name just that ID. */
export type ChapterTarget = Omit<Chapter, "id"> | string;

export function isChapterTarget(value: unknown): value is ChapterTarget {
	if (typeof value === "string") return isNotebookPageId(value);
	if (!value || typeof value !== "object") return false;
	const { title, color } = value as Partial<Chapter>;
	return typeof title === "string" && (title === "" || title.trim().length > 0) && title.length <= 80 &&
		color !== undefined && CHAPTER_COLORS.includes(color);
}

/** One stored page (the notebook.json entry). */
export interface NotebookPage {
	/** Stable chapter-local page number. Deleting a page never shifts its neighbors. */
	chapter?: Chapter & { number: number };
	id: string;
	kind: NotebookPageKind;
	/** Bumped on every saved change; 0 = never saved (an empty new page). */
	version: number;
	/** The version last attached to an answer (0 = never sent). */
	sentVersion: number;
	/** Whether the page has any visible content (blank ink pages are never sent). */
	hasContent: boolean;
	/** Snapshot image extension of the CURRENT version. */
	ext: "png" | "jpg";
	updatedAt: string;
	/** The question that was open when the last saved strokes were begun. Empty if none was. */
	question?: string;
	/** Present on a sheet: the parts of the storage grid that hold strokes. */
	parts?: NotebookPart[];
	/** Present on a sheet: its pictures, in reading order. `sentVersion`
	 *  equals `version` exactly when no picture is waiting to be sent. */
	pictures?: NotebookPicture[];
}

export interface NotebookRecord {
	chatId: string;
	pages: NotebookPage[];
}

/** What an answer's record carries per attached page. */
export interface NotebookAttachment {
	pageId: string;
	/** 1-based position in the notebook when it was sent (labels only). */
	pageNumber: number;
	/** The name of the page's chapter (labels only: the picture does not show it). */
	chapter?: string;
	kind: NotebookPageKind;
	version: number;
	/** `<pageId>-v<version>.<ext>` (a photo or pre-sheet page),
	 *  `<pageId>-v<version>-<n>.png` (a sheet picture) or
	 *  `<pageId>-p<col>_<row>-v<version>.png` (a grid part of 2026-12-08) —
	 *  validated by isNotebookFileName. */
	file: string;
	mimeType: "image/png" | "image/jpeg";
	/** Present when the sheet was sent as several pictures: which one (from 1). */
	picture?: { index: number; of: number };
	/** Present when the image is one grid part of a sheet saved on 2026-12-08. */
	part?: { col: number; row: number };
}

/** Image bytes as the provider wire wants them (pi's ImageContent shape). */
export interface NotebookImage {
	data: string;
	mimeType: string;
}

/** How many of the most recent attachment-carrying answers keep their
 *  images in the model context (owner-approved plan, 2026-10-31). Older
 *  ones become a one-line placeholder — the files stay on disk and in the
 *  desktop transcript. */
export const NOTEBOOK_IMAGE_WINDOW = 3;

/** Parts lie within this many columns/rows of the origin. */
export const NOTEBOOK_PART_LIMIT = 9999;

const PAGE_ID = /^pg_[A-Za-z0-9]{6,32}$/;
const FILE_NAME = /^pg_[A-Za-z0-9]{6,32}(-p-?[0-9]{1,4}_-?[0-9]{1,4})?-v[1-9][0-9]{0,6}(-[1-9][0-9]{0,2})?\.(png|jpg)$/;

export function isNotebookPageId(id: unknown): id is string {
	return typeof id === "string" && PAGE_ID.test(id);
}

/** The ONLY accepted attachment file shape — no separators, no traversal. */
export function isNotebookFileName(name: unknown): name is string {
	return typeof name === "string" && FILE_NAME.test(name);
}

export function notebookFileName(pageId: string, version: number, ext: "png" | "jpg"): string {
	return `${pageId}-v${version}.${ext}`;
}

export function isNotebookPartIndex(n: unknown): n is number {
	return Number.isSafeInteger(n) && Math.abs(n as number) <= NOTEBOOK_PART_LIMIT;
}

export function isNotebookPart(part: unknown): part is NotebookPart {
	const p = part as NotebookPart | null;
	if (typeof p !== "object" || p === null || !isNotebookPartIndex(p.col) || !isNotebookPartIndex(p.row)) return false;
	if (p.version === undefined && p.sentVersion === undefined) return true;
	return Number.isSafeInteger(p.version) && p.version! > 0 && Number.isSafeInteger(p.sentVersion) && p.sentVersion! >= 0;
}

/** A part that is itself a picture (a sheet saved on 2026-12-08). */
export function isGridPicture(part: NotebookPart): part is Required<NotebookPart> {
	return part.version !== undefined && part.sentVersion !== undefined;
}

export function notebookPartFileName(pageId: string, col: number, row: number, version: number): string {
	return `${pageId}-p${col}_${row}-v${version}.png`;
}

/** Grid parts in reading order: top row first, left to right. */
export function partsInReadingOrder<T extends NotebookPart>(parts: readonly T[]): T[] {
	return [...parts].sort((a, b) => a.row - b.row || a.col - b.col);
}

/** The most pictures one sheet is sent as. */
export const NOTEBOOK_PICTURE_LIMIT = 400;

export function isNotebookPicture(picture: unknown): picture is NotebookPicture {
	const p = picture as NotebookPicture | null;
	return typeof p === "object" && p !== null &&
		Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y) &&
		Number.isSafeInteger(p.width) && p.width > 0 &&
		Number.isSafeInteger(p.height) && p.height > 0 &&
		isNotebookFileName(p.file) &&
		Number.isSafeInteger(p.version) && p.version > 0 &&
		Number.isSafeInteger(p.sentVersion) && p.sentVersion >= 0;
}

/** `n`: the picture's place (from 1) among those drawn at this version. */
export function notebookPictureFileName(pageId: string, version: number, n: number): string {
	return `${pageId}-v${version}-${n}.png`;
}

/** What an answer should carry: pages (and sheet pictures) changed since
 *  their last send, and not blank. Notebook order is kept; pageNumber is
 *  the 1-based position. */
export function changedPageAttachments(notebook: NotebookRecord | null): NotebookAttachment[] {
	if (!notebook) return [];
	const out: NotebookAttachment[] = [];
	notebook.pages.forEach((page, i) => {
		if (!page.hasContent) return;
		const place = { pageId: page.id, pageNumber: i + 1, ...(page.chapter?.title ? { chapter: page.chapter.title } : {}), kind: page.kind };
		if (page.pictures) {
			const of = page.pictures.length;
			page.pictures.forEach((picture, k) => {
				if (picture.version <= picture.sentVersion) return;
				out.push({
					...place,
					version: picture.version,
					file: picture.file,
					mimeType: "image/png",
					...(of > 1 ? { picture: { index: k + 1, of } } : {}),
				});
			});
			return;
		}
		if (page.parts) {
			for (const part of partsInReadingOrder(page.parts.filter(isGridPicture))) {
				if (part.version <= part.sentVersion) continue;
				out.push({
					...place,
					version: part.version,
					file: notebookPartFileName(page.id, part.col, part.row, part.version),
					mimeType: "image/png",
					part: { col: part.col, row: part.row },
				});
			}
			return;
		}
		if (page.version <= page.sentVersion) return;
		out.push({
			...place,
			version: page.version,
			file: notebookFileName(page.id, page.version, page.ext),
			mimeType: page.ext === "png" ? "image/png" : "image/jpeg",
		});
	});
	return out;
}

/** Validate attachments read back from a record (foreign/old/tampered
 *  records degrade to omission — never a crash, never a stray path). */
export function validNotebookAttachments(value: unknown): NotebookAttachment[] {
	if (!Array.isArray(value)) return [];
	return value.filter((a): a is NotebookAttachment =>
		typeof a === "object" && a !== null &&
		isNotebookPageId((a as NotebookAttachment).pageId) &&
		isNotebookFileName((a as NotebookAttachment).file) &&
		((a as NotebookAttachment).kind === "ink" || (a as NotebookAttachment).kind === "photo") &&
		((a as NotebookAttachment).mimeType === "image/png" || (a as NotebookAttachment).mimeType === "image/jpeg") &&
		Number.isSafeInteger((a as NotebookAttachment).pageNumber) &&
		((a as NotebookAttachment).chapter === undefined || typeof (a as NotebookAttachment).chapter === "string") &&
		Number.isSafeInteger((a as NotebookAttachment).version) &&
		((a as NotebookAttachment).picture === undefined || (
			Number.isSafeInteger((a as NotebookAttachment).picture?.index) &&
			Number.isSafeInteger((a as NotebookAttachment).picture?.of) &&
			(a as NotebookAttachment).picture!.index >= 1 &&
			(a as NotebookAttachment).picture!.index <= (a as NotebookAttachment).picture!.of
		)) &&
		((a as NotebookAttachment).part === undefined || (
			isNotebookPartIndex((a as NotebookAttachment).part?.col) &&
			isNotebookPartIndex((a as NotebookAttachment).part?.row)
		)),
	);
}

/** The model-facing label that precedes each image. */
export function notebookPageLabel(a: NotebookAttachment): string {
	const chapter = a.chapter ? `, chapter "${a.chapter}"` : "";
	if (a.kind === "photo") return `The learner's notebook${chapter} — page ${a.pageNumber} (photo of paper notes), new or changed since their last answer:`;
	if (a.picture) {
		return `The learner's iPad notebook${chapter} — page ${a.pageNumber}, picture ${a.picture.index} of ${a.picture.of} (handwriting/sketch), new or changed since their last answer. This page is a large sheet, sent as ${a.picture.of} pictures in reading order (top to bottom, then left to right). Where a cut had to pass through writing, the next picture repeats that strip:`;
	}
	if (a.part) {
		return `The learner's iPad notebook${chapter} — page ${a.pageNumber}, part column ${a.part.col} / row ${a.part.row} of an endless sheet (handwriting/sketch), new or changed since their last answer. Parts form a grid (columns run right, rows run down) and overlap a little, so writing near an edge can appear in two parts:`;
	}
	return `The learner's iPad notebook${chapter} — page ${a.pageNumber} (handwriting/sketch), new or changed since their last answer:`;
}

/** How a person names an attachment: "page 2", "page 2 · picture 1 of 3",
 *  or "page 2 · part 1/0" (a grid part of 2026-12-08). */
export function notebookAttachmentName(a: NotebookAttachment): string {
	if (a.picture) return `page ${a.pageNumber} · picture ${a.picture.index} of ${a.picture.of}`;
	return a.part ? `page ${a.pageNumber} · part ${a.part.col}/${a.part.row}` : `page ${a.pageNumber}`;
}

/** The placeholder for an attachment outside the image window. */
export function notebookPlaceholder(attachments: NotebookAttachment[]): string {
	const pages = [...new Set(attachments.map((a) => a.pageNumber))];
	return `[The learner's notebook page${pages.length === 1 ? "" : "s"} ${pages.join(", ")} ${pages.length === 1 ? "was" : "were"} attached to this answer; the image${attachments.length === 1 ? " is" : "s are"} omitted here to save context.]`;
}

/** The placeholder when the conversation model cannot read images. */
export function notebookNoVisionNote(attachments: NotebookAttachment[]): string {
	return `[The learner attached ${attachments.length} notebook page image${attachments.length === 1 ? "" : "s"} to this answer, but the current model cannot read images, so they were not sent.]`;
}
