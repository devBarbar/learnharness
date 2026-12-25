/**
 * The companion notebook's ink model: vector strokes on an endless sheet,
 * rendered with pressure-varying width. The sheet reaches the model as
 * PICTURES that follow the ink: one of the whole sheet, or several cut
 * through blank paper once the sheet is very large. Strokes are STORED in a
 * grid of page-sized parts, which has nothing to do with the pictures. Pure
 * geometry + canvas drawing (no React), so the logic is unit-tested directly.
 */

/** One part of the storage grid, in logical units: the size of a page
 *  before the sheet existed. */
export const PAGE_WIDTH = 1600;
export const PAGE_HEIGHT = 2200;
/** The most ink one picture shows. A larger sheet is sent as several pictures. */
export const PICTURE_MAX_WIDTH = 2 * PAGE_WIDTH;
export const PICTURE_MAX_HEIGHT = 2 * PAGE_HEIGHT;
/** When a cut has to pass through ink, the next picture repeats this much. */
export const PICTURE_OVERLAP = 400;
/** A picture's long side in pixels, at most (larger ones are scaled down). */
export const PICTURE_MAX_PIXELS = 2000;
/** Blank paper kept around the ink in a picture. */
const PICTURE_PADDING = 40;
/** A picture is never smaller than this on either side. */
const PICTURE_MIN_SIDE = 240;

export type InkTool = "pen" | "highlighter";

export interface Stroke {
	tool: InkTool;
	color: string;
	/** Base width in logical units. */
	width: number;
	/** [x, y, pressure 0..1] in logical sheet coordinates (any sign). */
	points: Array<[number, number, number]>;
}

export interface Rect {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

export interface PartRef {
	col: number;
	row: number;
}

export function serializeStrokes(strokes: readonly Stroke[]): string {
	// Round to 0.1 px / 0.01 pressure: an order of magnitude smaller JSON.
	return JSON.stringify({
		v: 1,
		strokes: strokes.map((s) => ({
			...s,
			points: s.points.map(([x, y, p]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(p * 100) / 100]),
		})),
	});
}

export function parseStrokes(json: string | null | undefined): Stroke[] {
	if (!json) return [];
	try {
		const parsed = JSON.parse(json) as { strokes?: unknown };
		if (!Array.isArray(parsed.strokes)) return [];
		return parsed.strokes.filter((s): s is Stroke =>
			typeof s === "object" && s !== null &&
			((s as Stroke).tool === "pen" || (s as Stroke).tool === "highlighter") &&
			typeof (s as Stroke).color === "string" &&
			typeof (s as Stroke).width === "number" &&
			Array.isArray((s as Stroke).points) &&
			(s as Stroke).points.length > 0 &&
			(s as Stroke).points.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])),
		);
	} catch {
		return [];
	}
}

/** Width at a point: pressure thins/thickens the pen; highlighters stay flat. */
export function widthAt(stroke: Stroke, pressure: number): number {
	if (stroke.tool === "highlighter") return stroke.width;
	const p = pressure > 0 ? pressure : 0.5; // mice/fingers report 0 or 0.5
	return stroke.width * (0.35 + p * 1.1);
}

// ─── geometry ──────────────────────────────────────────────────────────────

export function intersects(a: Rect, b: Rect): boolean {
	return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

const bounds = new WeakMap<Stroke, Rect>();

/** The ink's box, its width included. Cached per stroke, so ask only about
 *  finished strokes (a stroke still being drawn keeps growing). */
export function strokeBounds(stroke: Stroke): Rect {
	const cached = bounds.get(stroke);
	if (cached) return cached;
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const [x, y] of stroke.points) {
		if (x < x0) x0 = x;
		if (x > x1) x1 = x;
		if (y < y0) y0 = y;
		if (y > y1) y1 = y;
	}
	const rect = { x0: x0 - stroke.width, y0: y0 - stroke.width, x1: x1 + stroke.width, y1: y1 + stroke.width };
	bounds.set(stroke, rect);
	return rect;
}

export function unionBounds(strokes: readonly Stroke[]): Rect | null {
	if (strokes.length === 0) return null;
	const out = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
	for (const s of strokes) {
		const b = strokeBounds(s);
		if (b.x0 < out.x0) out.x0 = b.x0;
		if (b.y0 < out.y0) out.y0 = b.y0;
		if (b.x1 > out.x1) out.x1 = b.x1;
		if (b.y1 > out.y1) out.y1 = b.y1;
	}
	return out;
}

/** What changed between two stroke lists (strokes are compared by identity). */
export function diffStrokes(before: readonly Stroke[], after: readonly Stroke[]): { added: Stroke[]; removed: Stroke[] } {
	let same = 0;
	const shared = Math.min(before.length, after.length);
	while (same < shared && before[same] === after[same]) same++;
	const gone = before.slice(same);
	const fresh = after.slice(same);
	if (gone.length === 0 || fresh.length === 0) return { added: fresh, removed: gone };
	const was = new Set(gone);
	const is = new Set(fresh);
	return { added: fresh.filter((s) => !was.has(s)), removed: gone.filter((s) => !is.has(s)) };
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const dx = bx - ax;
	const dy = by - ay;
	const len2 = dx * dx + dy * dy;
	const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Does the eraser circle touch the stroke? */
export function strokeHit(stroke: Stroke, x: number, y: number, radius: number): boolean {
	const pts = stroke.points;
	const reach = radius + stroke.width;
	const box = strokeBounds(stroke);
	if (x < box.x0 - radius || x > box.x1 + radius || y < box.y0 - radius || y > box.y1 + radius) return false;
	if (pts.length === 1) return Math.hypot(pts[0]![0] - x, pts[0]![1] - y) <= reach;
	for (let i = 1; i < pts.length; i++) {
		if (distanceToSegment(x, y, pts[i - 1]![0], pts[i - 1]![1], pts[i]![0], pts[i]![1]) <= reach) return true;
	}
	return false;
}

/** Stroke eraser: whole strokes the circle touches are removed. */
export function eraseAt(strokes: readonly Stroke[], x: number, y: number, radius: number): Stroke[] {
	const kept = strokes.filter((s) => !strokeHit(s, x, y, radius));
	return kept.length === strokes.length ? (strokes as Stroke[]) : kept;
}

// ─── the storage grid ──────────────────────────────────────────────────────

export function partKey(col: number, row: number): string {
	return `${col}_${row}`;
}

export function parsePartKey(key: string): PartRef {
	const [col, row] = key.split("_").map(Number);
	return { col: col!, row: row! };
}

/** The part a stroke is stored with: the one its first point lies in. */
export function homePart(stroke: Stroke): PartRef {
	const [x, y] = stroke.points[0]!;
	return { col: Math.floor(x / PAGE_WIDTH), row: Math.floor(y / PAGE_HEIGHT) };
}

export function partStrokes(strokes: readonly Stroke[], col: number, row: number): Stroke[] {
	return strokes.filter((s) => {
		const home = homePart(s);
		return home.col === col && home.row === row;
	});
}

// ─── the pictures ──────────────────────────────────────────────────────────

/** Cut one axis into stretches of at most `max`, given where ink lies on it.
 *  A cut falls in a blank gap that keeps the stretch at least half full:
 *  the last such gap, or the widest (`widest`). With no such gap the cut is
 *  forced through ink at `max`, and the next stretch starts PICTURE_OVERLAP
 *  earlier. Stretches come back as [from, to] borders; the outer two are
 *  open (±Infinity). */
function cutAxis(ink: Array<[number, number]>, max: number, widest: boolean): Array<[number, number]> {
	const runs: Array<[number, number]> = [];
	for (const [a, b] of [...ink].sort((p, q) => p[0] - q[0])) {
		const last = runs[runs.length - 1];
		if (last && a <= last[1]) last[1] = Math.max(last[1], b);
		else runs.push([a, b]);
	}
	const out: Array<[number, number]> = [];
	if (runs.length === 0) return out;
	const end = runs[runs.length - 1]![1];
	let start = runs[0]![0];
	let from = -Infinity;
	for (;;) {
		if (end - start <= max) {
			out.push([from, Infinity]);
			return out;
		}
		const limit = start + max;
		let gap = -1;
		for (let i = 0; i < runs.length - 1; i++) {
			const edge = runs[i]![1];
			if (edge > limit) break;
			if (edge < start + max / 2) continue;
			if (!widest || gap < 0 || runs[i + 1]![0] - edge > runs[gap + 1]![0] - runs[gap]![1]) gap = i;
		}
		if (gap >= 0) {
			const cut = (runs[gap]![1] + runs[gap + 1]![0]) / 2;
			out.push([from, cut]);
			from = cut;
			start = runs[gap + 1]![0];
		} else {
			out.push([from, limit]);
			from = limit - PICTURE_OVERLAP;
			start = from;
		}
	}
}

/** The pictures a sheet is sent as, in reading order (rows top to bottom,
 *  each row left to right). Usually one: all the ink, padded. A sheet whose
 *  ink is wider than PICTURE_MAX_WIDTH or taller than PICTURE_MAX_HEIGHT is
 *  cut into rows from the top, and a row that is too wide into columns from
 *  the left, so writing added below or to the right leaves the earlier
 *  pictures as they were. */
export function sheetPictures(strokes: readonly Stroke[]): Rect[] {
	const boxes = strokes.map(strokeBounds);
	const out: Rect[] = [];
	// Between rows the last gap is a line break. Between columns it may be the
	// space after one letter, so there the widest gap is taken.
	for (const [top, bottom] of cutAxis(boxes.map((b) => [b.y0, b.y1]), PICTURE_MAX_HEIGHT, false)) {
		const row = boxes.filter((b) => b.y0 < bottom && b.y1 > top);
		for (const [left, right] of cutAxis(row.map((b) => [b.x0, b.x1]), PICTURE_MAX_WIDTH, true)) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			for (const b of row) {
				if (b.x0 >= right || b.x1 <= left) continue;
				x0 = Math.min(x0, Math.max(b.x0, left));
				y0 = Math.min(y0, Math.max(b.y0, top));
				x1 = Math.max(x1, Math.min(b.x1, right));
				y1 = Math.max(y1, Math.min(b.y1, bottom));
			}
			if (x0 === Infinity) continue;
			// Padding never reaches past a cut; a tiny picture grows around its ink.
			const span = (lo: number, hi: number, min: number, max: number): [number, number] => {
				let a = Math.floor(Math.max(min, lo - PICTURE_PADDING));
				let b = Math.ceil(Math.min(max, hi + PICTURE_PADDING));
				if (b - a < PICTURE_MIN_SIDE) {
					a = Math.floor((a + b - PICTURE_MIN_SIDE) / 2);
					b = a + PICTURE_MIN_SIDE;
				}
				return [a, b];
			};
			const [px0, px1] = span(x0, x1, left, right);
			const [py0, py1] = span(y0, y1, top, bottom);
			out.push({ x0: px0, y0: py0, x1: px1, y1: py1 });
		}
	}
	return out;
}

export function sameRect(a: Rect, b: Rect): boolean {
	return a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
}

// ─── drawing ───────────────────────────────────────────────────────────────

/** Points closer together than `detail` add nothing at the current zoom. */
function thinned(pts: Stroke["points"], detail: number): Stroke["points"] {
	if (detail <= 0 || pts.length < 3) return pts;
	const out = [pts[0]!];
	let last = pts[0]!;
	for (let i = 1; i < pts.length - 1; i++) {
		const p = pts[i]!;
		if (Math.abs(p[0] - last[0]) < detail && Math.abs(p[1] - last[1]) < detail) continue;
		out.push(p);
		last = p;
	}
	out.push(pts[pts.length - 1]!);
	return out;
}

/** Draw one stroke (logical coordinates; the caller scales the context).
 *  `detail` (logical units) drops points too close to matter when zoomed out. */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, detail = 0): void {
	const pts = thinned(stroke.points, detail);
	if (pts.length === 0) return;
	ctx.save();
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.strokeStyle = stroke.color;
	ctx.fillStyle = stroke.color;
	if (stroke.tool === "highlighter") {
		ctx.globalAlpha = 0.35;
		ctx.lineWidth = stroke.width;
		ctx.beginPath();
		ctx.moveTo(pts[0]![0], pts[0]![1]);
		for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
		ctx.stroke();
		ctx.restore();
		return;
	}
	// A pen that only touches the page can send several points in one place. A line between them draws nothing.
	if (pts.every((p) => p[0] === pts[0]![0] && p[1] === pts[0]![1])) {
		ctx.beginPath();
		ctx.arc(pts[0]![0], pts[0]![1], widthAt(stroke, Math.max(...pts.map((p) => p[2]))) / 2, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
		return;
	}
	// Segment-by-segment quadratic midpoints: width follows pressure.
	for (let i = 1; i < pts.length; i++) {
		const [x0, y0] = i === 1 ? pts[0]! : [(pts[i - 2]![0] + pts[i - 1]![0]) / 2, (pts[i - 2]![1] + pts[i - 1]![1]) / 2];
		const [cx, cy, cp] = pts[i - 1]!;
		const [x1, y1] = [(pts[i - 1]![0] + pts[i]![0]) / 2, (pts[i - 1]![1] + pts[i]![1]) / 2];
		ctx.lineWidth = widthAt(stroke, (cp + pts[i]![2]) / 2);
		ctx.beginPath();
		ctx.moveTo(x0, y0);
		ctx.quadraticCurveTo(cx, cy, i === pts.length - 1 ? pts[i]![0] : x1, i === pts.length - 1 ? pts[i]![1] : y1);
		ctx.stroke();
	}
	ctx.restore();
}

/** One picture of the sheet as a white-background PNG data URL (what the
 *  model sees), at most PICTURE_MAX_PIXELS on its long side. */
export function exportPicturePng(strokes: readonly Stroke[], rect: Rect, doc: Document = document): string {
	const width = rect.x1 - rect.x0;
	const height = rect.y1 - rect.y0;
	const scale = Math.min(1, PICTURE_MAX_PIXELS / Math.max(width, height));
	const canvas = doc.createElement("canvas");
	canvas.width = Math.max(1, Math.round(width * scale));
	canvas.height = Math.max(1, Math.round(height * scale));
	const ctx = canvas.getContext("2d")!;
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.scale(scale, scale);
	ctx.translate(-rect.x0, -rect.y0);
	for (const s of strokes) if (intersects(strokeBounds(s), rect)) drawStroke(ctx, s);
	return canvas.toDataURL("image/png");
}

/** Downscale a photo to at most `max` px on its long side, as JPEG. */
export async function photoToJpeg(file: Blob, max = 2000, doc: Document = document): Promise<string> {
	const bitmap = await createImageBitmap(file);
	const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
	const canvas = doc.createElement("canvas");
	canvas.width = Math.round(bitmap.width * scale);
	canvas.height = Math.round(bitmap.height * scale);
	const ctx = canvas.getContext("2d")!;
	ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	bitmap.close();
	return canvas.toDataURL("image/jpeg", 0.85);
}

export function newPageId(): string {
	const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
	const bytes = crypto.getRandomValues(new Uint8Array(12));
	return `pg_${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")}`;
}
