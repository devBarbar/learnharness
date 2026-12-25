/**
 * The notebook drawing engine (no React): a view that pans and zooms over
 * the ink, and the pointer handling on top of it.
 *
 * Committed ink is drawn once into a grid of canvas tiles. Dragging the
 * sheet only moves those tiles, so it stays smooth however much is
 * written. A change of zoom redraws them at the new size. The stroke being
 * drawn lives on one canvas the size of the screen.
 *
 * Pencil and mouse draw. Fingers move the sheet: one drags, two zoom. A
 * finger that is down together with the Pencil is a resting palm and does
 * nothing until it lifts. With finger drawing on, one finger draws and two
 * fingers move the sheet.
 */

import { PAGE_HEIGHT, PAGE_WIDTH, diffStrokes, drawStroke, eraseAt, intersects, strokeBounds, unionBounds, type InkTool, type Rect, type Stroke } from "./ink.ts";

/** `x`/`y`: the sheet coordinates at the screen's top-left corner.
 *  `k`: CSS pixels per logical unit. */
export interface SheetView {
	x: number;
	y: number;
	k: number;
}

export interface SheetBrush {
	tool: InkTool | "eraser";
	color: string;
	width: number;
	fingerDraws: boolean;
}

export interface SheetHost {
	/** Book pages have a fixed paper rectangle. Older sheets remain unbounded. */
	fixed?: boolean;
	/** Takes the pointer input and clips the sheet. */
	wrap: HTMLElement;
	/** Receives the ink tiles. */
	tiles: HTMLElement;
	/** Shows the stroke being drawn. */
	live: HTMLCanvasElement;
	/** Printed on the paper, in logical units: moves and scales with it. */
	print?: HTMLElement | null;
	/** Where to open the sheet (null: the origin at 100%). */
	view: SheetView | null;
	onStrokes: (strokes: Stroke[], recordUndo: boolean) => void;
	onView: (view: SheetView) => void;
	/** Where the drawing pointer is (null: it lifted). */
	onPointer: (at: { clientX: number; clientY: number } | null) => void;
	/** A short touch in place. True when it was a command: the pen then leaves no dot. */
	onTap?: (x: number, y: number, finger: boolean) => boolean;
	/** Where the eraser passes. */
	onErase?: (points: ReadonlyArray<readonly [number, number, number]>) => void;
}

/** Tile side in CSS pixels. */
export const TILE = 512;
/** Zoom limits, relative to 100% (one part as wide as the screen). */
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 3;
/** 100% never draws a part wider than this many CSS pixels. */
const FIT_WIDTH_MAX = 1400;
/** The view's corner stays within this many logical units of the origin. */
const WORLD_LIMIT = PAGE_WIDTH * 4000;
/** Ink is drawn this many CSS pixels beyond the screen's edges. */
const EDGE = 64;
/** Eraser radius in logical units at 100%. */
const ERASER_RADIUS = 18;
/** Blank paper around the ink after "Show everything", in logical units. */
const FIT_PADDING = 80;
/** A second finger this soon after the first turns a finger stroke into a two-finger move. */
const SECOND_FINGER_MS = 250;
/** A finger moves the sheet only after travelling this far (CSS pixels):
 *  a hand settling on the glass before the Pencil lands must not nudge it. */
const FINGER_SLOP = 8;
/** A touch that stays this short, and this small (logical units), is a tap. */
const TAP_MS = 400;
const TAP_SIZE = 14;

const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));

export function panBy(view: SheetView, dx: number, dy: number): SheetView {
	return {
		k: view.k,
		x: clamp(view.x - dx / view.k, -WORLD_LIMIT, WORLD_LIMIT),
		y: clamp(view.y - dy / view.k, -WORLD_LIMIT, WORLD_LIMIT),
	};
}

/** Zoom by `factor`, keeping the sheet point under screen point (px, py) in place. */
export function zoomAt(view: SheetView, px: number, py: number, factor: number, min: number, max: number): SheetView {
	const k = clamp(view.k * factor, min, max);
	return {
		k,
		x: clamp(view.x + px / view.k - px / k, -WORLD_LIMIT, WORLD_LIMIT),
		y: clamp(view.y + py / view.k - py / k, -WORLD_LIMIT, WORLD_LIMIT),
	};
}

/** The opening view: part 0/0 across the screen, centred when the screen is wider. */
export function homeView(width: number, base: number): SheetView {
	return { k: base, x: (PAGE_WIDTH - width / base) / 2, y: 0 };
}

/** Book paper always fills its aspect-ratio matched viewport, even after a pinch.
 *  It moves up only to show what the keyboard covers (the lowest `covered` pixels). */
export function paperView(view: SheetView, width: number, height: number, covered = 0): SheetView {
	const base = Math.max(width / PAGE_WIDTH, height / PAGE_HEIGHT);
	const k = clamp(view.k, base, base * MAX_ZOOM);
	return {
		k,
		x: clamp(view.x, 0, Math.max(0, PAGE_WIDTH - width / k)),
		y: clamp(view.y, 0, Math.max(0, PAGE_HEIGHT - (height - covered) / k)),
	};
}

/** The view that shows all of `ink`, never closer than 100%. */
export function fitView(ink: Rect, width: number, height: number, base: number): SheetView {
	const w = ink.x1 - ink.x0 + FIT_PADDING * 2;
	const h = ink.y1 - ink.y0 + FIT_PADDING * 2;
	const k = clamp(Math.min(width / w, height / h), base * MIN_ZOOM, base);
	return { k, x: (ink.x0 + ink.x1) / 2 - width / (2 * k), y: (ink.y0 + ink.y1) / 2 - height / (2 * k) };
}

/** The tiles (drawn at zoom `tileK`) that cover the screen plus its edge. */
export function tileRange(view: SheetView, tileK: number, width: number, height: number): { i0: number; i1: number; j0: number; j1: number } {
	const edge = (EDGE * tileK) / view.k;
	return {
		i0: Math.floor((view.x * tileK - edge) / TILE),
		i1: Math.floor(((view.x + width / view.k) * tileK + edge) / TILE),
		j0: Math.floor((view.y * tileK - edge) / TILE),
		j1: Math.floor(((view.y + height / view.k) * tileK + edge) / TILE),
	};
}

interface Tile {
	i: number;
	j: number;
	canvas: HTMLCanvasElement;
	/** Drawn with the current strokes. */
	ready: boolean;
}

interface Finger {
	x: number;
	y: number;
	/** A palm: it was down together with the drawing pointer. */
	ignored: boolean;
	/** It has travelled past the slop and now moves the sheet. */
	moving: boolean;
	/** When it landed, if it is the only finger. */
	alone: number | null;
}

interface Pen {
	pointerId: number;
	/** Null while erasing. */
	stroke: Stroke | null;
	finger: boolean;
	since: number;
	at: { x: number; y: number };
}

export class Sheet {
	private view: SheetView = { x: 0, y: 0, k: 1 };
	private base = 1;
	private width = 0;
	private height = 0;
	private dpr = 1;
	/** The zoom the tiles were drawn at. */
	private tileK = 1;
	private tiles = new Map<string, Tile>();
	private strokes: Stroke[] = [];
	private brush: SheetBrush = { tool: "pen", color: "#1a1a1a", width: 5, fingerDraws: false };
	private keyboard = 0;
	private pen: Pen | null = null;
	private touches = new Map<number, Finger>();
	private rect = { left: 0, top: 0 };
	private frame = 0;
	private liveFrame = 0;
	private settle: ReturnType<typeof setTimeout> | undefined;
	private lastRetile = 0;
	private observer: ResizeObserver;
	private host: SheetHost;

	constructor(host: SheetHost) {
		this.host = host;
		const { wrap } = host;
		wrap.addEventListener("pointerdown", this.onDown);
		wrap.addEventListener("pointermove", this.onMove);
		wrap.addEventListener("pointerup", this.onUp);
		wrap.addEventListener("pointercancel", this.onUp);
		wrap.addEventListener("wheel", this.onWheel, { passive: false });
		// The browser must never scroll, zoom or select on its own here.
		wrap.addEventListener("touchstart", this.block, { passive: false });
		wrap.addEventListener("touchmove", this.block, { passive: false });
		wrap.addEventListener("gesturestart", this.block);
		this.observer = new ResizeObserver(this.resize);
		this.observer.observe(wrap);
	}

	destroy(): void {
		const { wrap } = this.host;
		wrap.removeEventListener("pointerdown", this.onDown);
		wrap.removeEventListener("pointermove", this.onMove);
		wrap.removeEventListener("pointerup", this.onUp);
		wrap.removeEventListener("pointercancel", this.onUp);
		wrap.removeEventListener("wheel", this.onWheel);
		wrap.removeEventListener("touchstart", this.block);
		wrap.removeEventListener("touchmove", this.block);
		wrap.removeEventListener("gesturestart", this.block);
		this.observer.disconnect();
		cancelAnimationFrame(this.frame);
		cancelAnimationFrame(this.liveFrame);
		clearTimeout(this.settle);
		this.dropTiles();
	}

	setBrush(brush: SheetBrush): void {
		this.brush = brush;
	}

	/** The keyboard covers this many pixels at the bottom of the screen. */
	setKeyboard(height: number): void {
		this.keyboard = height;
		if (this.width) this.setView(this.view);
	}

	/** Take a new stroke list and redraw only what differs. */
	setStrokes(next: Stroke[]): void {
		const { added, removed } = diffStrokes(this.strokes, next);
		this.strokes = next;
		if (added.length === 0 && removed.length === 0) return;
		if (removed.length === 0) {
			for (const s of added) this.paint(s);
			return;
		}
		const changed = unionBounds([...added, ...removed])!;
		for (const t of this.tiles.values()) if (t.ready && intersects(this.tileRect(t), changed)) this.renderTile(t);
	}

	/** Show all the ink (or the origin, on a blank sheet). */
	fit(): void {
		if (!this.width) return;
		if (this.host.fixed) { this.setView({ x: 0, y: 0, k: this.base }); return; }
		const ink = unionBounds(this.strokes);
		this.setView(ink ? fitView(ink, this.width, this.height, this.base) : homeView(this.width, this.base));
	}

	// ─── the view ──────────────────────────────────────────────────────────

	private setView(view: SheetView): void {
		const covered = clamp(this.host.wrap.getBoundingClientRect().bottom - innerHeight + this.keyboard, 0, this.height);
		this.view = this.host.fixed ? paperView(view, this.width, this.height, covered) : view;
		this.host.onView(this.view);
		if (!this.frame) this.frame = requestAnimationFrame(this.apply);
	}

	/** The view's corner, snapped to whole device pixels while the tiles are
	 *  shown at their own zoom: they then meet without seams, and the stroke
	 *  being drawn lands exactly where it will stay. */
	private origin(): { x: number; y: number } {
		if (this.view.k !== this.tileK) return this.view;
		const q = this.view.k * this.dpr;
		return { x: Math.round(this.view.x * q) / q, y: Math.round(this.view.y * q) / q };
	}

	private resize = (): void => {
		const { wrap, live } = this.host;
		const width = wrap.clientWidth;
		const height = wrap.clientHeight;
		if (!width || !height) return;
		const first = this.width === 0;
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const sharper = dpr !== this.dpr;
		this.width = width;
		this.height = height;
		this.dpr = dpr;
		this.base = this.host.fixed ? Math.max(width / PAGE_WIDTH, height / PAGE_HEIGHT) : Math.min(width, FIT_WIDTH_MAX) / PAGE_WIDTH;
		live.width = Math.round(width * dpr);
		live.height = Math.round(height * dpr);
		if (this.host.fixed) this.view = { x: 0, y: 0, k: this.base };
		else if (first) this.view = this.host.view ?? homeView(width, this.base);
		this.view = { ...this.view, k: clamp(this.view.k, this.base * MIN_ZOOM, this.base * MAX_ZOOM) };
		if (first || sharper) this.retile();
		else this.apply();
		this.paintLive();
	};

	private apply = (): void => {
		this.frame = 0;
		if (!this.width) return;
		const ratio = this.view.k / this.tileK;
		if (ratio !== 1) {
			// Mid-pinch the tiles are only stretched. They are redrawn when the
			// zoom has moved far, and once more when it comes to rest.
			if ((ratio > 1.4 || ratio < 0.7) && performance.now() - this.lastRetile > 150) {
				this.retile();
				return;
			}
			clearTimeout(this.settle);
			this.settle = setTimeout(() => { if (this.view.k !== this.tileK) this.retile(); }, 140);
		}
		this.layout();
		this.fill(8);
	};

	// ─── tiles ─────────────────────────────────────────────────────────────

	private tileRect(t: Tile): Rect {
		const side = TILE / this.tileK;
		return { x0: t.i * side, y0: t.j * side, x1: (t.i + 1) * side, y1: (t.j + 1) * side };
	}

	private dropTiles(): void {
		for (const t of this.tiles.values()) {
			t.canvas.width = 0; // Safari keeps a canvas's memory until it is emptied
			t.canvas.remove();
		}
		this.tiles.clear();
	}

	private retile(): void {
		clearTimeout(this.settle);
		this.lastRetile = performance.now();
		this.tileK = this.view.k;
		this.dropTiles();
		this.layout();
		this.fill(48);
	}

	/** Create the tiles the screen needs, drop the ones far away, place them all. */
	private layout(): void {
		const { i0, i1, j0, j1 } = tileRange(this.view, this.tileK, this.width, this.height);
		for (const [key, t] of this.tiles) {
			if (t.i >= i0 - 1 && t.i <= i1 + 1 && t.j >= j0 - 1 && t.j <= j1 + 1) continue;
			t.canvas.width = 0;
			t.canvas.remove();
			this.tiles.delete(key);
		}
		// Zooming far out mid-pinch would ask for many small tiles: cap them
		// until the tiles are redrawn at the new zoom.
		const cap = 2 * (Math.ceil((this.width + 2 * EDGE) / TILE) + 1) * (Math.ceil((this.height + 2 * EDGE) / TILE) + 1);
		const side = Math.round(TILE * this.dpr);
		for (let j = j0; j <= j1; j++) {
			for (let i = i0; i <= i1; i++) {
				const key = `${i}_${j}`;
				if (this.tiles.has(key) || this.tiles.size >= cap) continue;
				const canvas = document.createElement("canvas");
				canvas.width = side;
				canvas.height = side;
				canvas.style.cssText = `position:absolute;left:0;top:0;width:${TILE}px;height:${TILE}px;transform-origin:0 0;pointer-events:none`;
				this.host.tiles.appendChild(canvas);
				this.tiles.set(key, { i, j, canvas, ready: false });
			}
		}
		const { x, y } = this.origin();
		const stretch = this.view.k / this.tileK;
		const side0 = TILE / this.tileK;
		for (const t of this.tiles.values()) {
			const left = (t.i * side0 - x) * this.view.k;
			const top = (t.j * side0 - y) * this.view.k;
			t.canvas.style.transform = stretch === 1 ? `translate(${left}px,${top}px)` : `translate(${left}px,${top}px) scale(${stretch})`;
		}
		if (this.host.print) this.host.print.style.transform = `translate(${-x * this.view.k}px,${-y * this.view.k}px) scale(${this.view.k})`;
	}

	/** Draw waiting tiles for about `budget` ms; the rest follow next frame. */
	private fill(budget: number): void {
		const start = performance.now();
		let waiting = false;
		for (const t of this.tiles.values()) {
			if (t.ready) continue;
			if (waiting || performance.now() - start > budget) { waiting = true; continue; }
			this.renderTile(t);
		}
		if (waiting && !this.frame) this.frame = requestAnimationFrame(this.apply);
	}

	private tileContext(t: Tile): { ctx: CanvasRenderingContext2D; scale: number } {
		const ctx = t.canvas.getContext("2d")!;
		const side = t.canvas.width;
		const scale = (this.tileK * side) / TILE;
		ctx.setTransform(scale, 0, 0, scale, -t.i * side, -t.j * side);
		return { ctx, scale };
	}

	private renderTile(t: Tile): void {
		const { ctx, scale } = this.tileContext(t);
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, t.canvas.width, t.canvas.height);
		ctx.restore();
		const area = this.tileRect(t);
		for (const s of this.strokes) if (intersects(strokeBounds(s), area)) drawStroke(ctx, s, 0.75 / scale);
		t.ready = true;
	}

	/** Add one finished stroke to the tiles it crosses. */
	private paint(stroke: Stroke): void {
		const box = strokeBounds(stroke);
		for (const t of this.tiles.values()) {
			if (!t.ready || !intersects(this.tileRect(t), box)) continue;
			const { ctx, scale } = this.tileContext(t);
			drawStroke(ctx, stroke, 0.75 / scale);
		}
	}

	private paintLive = (): void => {
		this.liveFrame = 0;
		const { live } = this.host;
		const ctx = live.getContext("2d")!;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, live.width, live.height);
		const stroke = this.pen?.stroke;
		if (!stroke) return;
		const { x, y } = this.origin();
		const scale = this.view.k * this.dpr;
		ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
		drawStroke(ctx, stroke);
	};

	private requestLive(): void {
		if (!this.liveFrame) this.liveFrame = requestAnimationFrame(this.paintLive);
	}

	// ─── pointers ──────────────────────────────────────────────────────────

	private block = (e: Event): void => {
		e.preventDefault();
	};

	private at(e: { clientX: number; clientY: number }): { x: number; y: number } {
		return { x: e.clientX - this.rect.left, y: e.clientY - this.rect.top };
	}

	private toSheet(e: PointerEvent): [number, number, number] {
		const p = this.at(e);
		const { x, y } = this.origin();
		const sx = x + p.x / this.view.k;
		const sy = y + p.y / this.view.k;
		return this.host.fixed
			? [clamp(sx, 0, PAGE_WIDTH - 0.1), clamp(sy, 0, PAGE_HEIGHT - 0.1), e.pressure]
			: [sx, sy, e.pressure];
	}

	private capture(e: PointerEvent): void {
		try { this.host.wrap.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
	}

	private onDown = (e: PointerEvent): void => {
		if (!this.width) return;
		const box = this.host.wrap.getBoundingClientRect();
		this.rect = { left: box.left, top: box.top };
		const p = this.at(e);
		if (e.pointerType === "touch") {
			const drawsNow = this.brush.fingerDraws && !this.pen && this.touches.size === 0;
			if (!drawsNow) {
				const pen = this.pen;
				if (pen?.finger && pen.stroke && performance.now() - pen.since < SECOND_FINGER_MS) {
					// Two fingers landed almost together: they move the sheet, nothing is drawn.
					this.pen = null;
					this.host.onPointer(null);
					this.paintLive();
					this.touches.set(pen.pointerId, { ...pen.at, ignored: false, moving: true, alone: null });
					this.touches.set(e.pointerId, { ...p, ignored: false, moving: true, alone: null });
				} else {
					const alone = this.touches.size === 0 ? performance.now() : null;
					for (const t of this.touches.values()) t.alone = null;
					this.touches.set(e.pointerId, { ...p, ignored: this.pen !== null, moving: false, alone });
				}
				this.capture(e);
				return;
			}
		}
		if (this.pen) return; // one drawing pointer at a time
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.preventDefault();
		this.capture(e);
		for (const t of this.touches.values()) t.ignored = true;
		this.host.onPointer(e);
		const point = this.toSheet(e);
		const pen = { pointerId: e.pointerId, finger: e.pointerType === "touch", since: performance.now(), at: p };
		if (this.brush.tool === "eraser") {
			this.pen = { ...pen, stroke: null };
			this.erase([point], true);
			return;
		}
		const { tool, color, width } = this.brush;
		this.pen = { ...pen, stroke: { tool, color, width, points: [point] } };
		this.paintLive();
	};

	private onMove = (e: PointerEvent): void => {
		const touch = this.touches.get(e.pointerId);
		if (touch) {
			this.gesture(touch, this.at(e));
			return;
		}
		const pen = this.pen;
		if (!pen || pen.pointerId !== e.pointerId) return;
		pen.at = this.at(e);
		this.host.onPointer(e);
		const coalesced = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		const events = coalesced.length > 0 ? coalesced : [e];
		if (!pen.stroke) {
			this.erase(events.map((ev) => this.toSheet(ev)), false);
			return;
		}
		for (const ev of events) pen.stroke.points.push(this.toSheet(ev));
		this.requestLive();
	};

	private onUp = (e: PointerEvent): void => {
		const short = (since: number | null): boolean => e.type === "pointerup" && since !== null && performance.now() - since < TAP_MS;
		const touch = this.touches.get(e.pointerId);
		if (touch) {
			this.touches.delete(e.pointerId);
			if (short(touch.alone) && !touch.ignored && !touch.moving) {
				const [x, y] = this.toSheet(e);
				this.host.onTap?.(x, y, true);
			}
			return;
		}
		const pen = this.pen;
		if (!pen || pen.pointerId !== e.pointerId) return;
		this.pen = null;
		this.host.onPointer(null);
		const [x, y] = pen.stroke?.points[0] ?? [0, 0];
		const dot = pen.stroke?.points.every((p) => Math.hypot(p[0] - x, p[1] - y) < TAP_SIZE);
		if (pen.stroke && !(dot && short(pen.since) && this.host.onTap?.(x, y, false))) {
			// Onto the tiles now: no flash before React hands the list back.
			const next = [...this.strokes, pen.stroke];
			this.setStrokes(next);
			this.host.onStrokes(next, true);
		}
		cancelAnimationFrame(this.liveFrame);
		this.paintLive();
	};

	private erase(points: Array<[number, number, number]>, recordUndo: boolean): void {
		this.host.onErase?.(points);
		const radius = (ERASER_RADIUS * this.base) / this.view.k;
		let kept = this.strokes;
		for (const [x, y] of points) kept = eraseAt(kept, x, y, radius);
		const changed = kept !== this.strokes;
		if (changed) this.setStrokes(kept);
		if (changed || recordUndo) this.host.onStrokes(kept, recordUndo);
	}

	/** One finger drags the sheet; two drag and zoom it. */
	private gesture(touch: Finger, to: { x: number; y: number }): void {
		if (!touch.moving && !touch.ignored && !this.pen) {
			if (Math.hypot(to.x - touch.x, to.y - touch.y) < FINGER_SLOP) return;
			touch.moving = true;
			touch.x = to.x;
			touch.y = to.y;
			return;
		}
		const active = this.pen ? [] : [...this.touches.values()].filter((t) => !t.ignored);
		let view = this.view;
		if (!touch.ignored && active.length === 1) {
			view = panBy(view, to.x - touch.x, to.y - touch.y);
		} else if (!touch.ignored && active.length >= 2 && (active[0] === touch || active[1] === touch)) {
			const other = active[0] === touch ? active[1]! : active[0]!;
			const before = Math.hypot(touch.x - other.x, touch.y - other.y);
			const after = Math.hypot(to.x - other.x, to.y - other.y);
			const mid = { x: (to.x + other.x) / 2, y: (to.y + other.y) / 2 };
			view = panBy(view, (to.x - touch.x) / 2, (to.y - touch.y) / 2);
			if (before > 8 && after > 8) view = zoomAt(view, mid.x, mid.y, after / before, this.base * MIN_ZOOM, this.base * MAX_ZOOM);
		}
		touch.x = to.x;
		touch.y = to.y;
		if (view !== this.view) this.setView(view);
	}

	private onWheel = (e: WheelEvent): void => {
		e.preventDefault();
		if (this.pen || !this.width) return;
		const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.height : 1;
		if (e.ctrlKey || e.metaKey) {
			const box = this.host.wrap.getBoundingClientRect();
			const factor = Math.exp(-e.deltaY * unit * 0.002);
			this.setView(zoomAt(this.view, e.clientX - box.left, e.clientY - box.top, factor, this.base * MIN_ZOOM, this.base * MAX_ZOOM));
			return;
		}
		this.setView(panBy(this.view, -e.deltaX * unit, -e.deltaY * unit));
	};
}
