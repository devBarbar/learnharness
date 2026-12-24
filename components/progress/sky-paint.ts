import { dialAngle, lessonAt, levelAt, slotDate, type ReadinessLevel, type Sky, type SkySubject, type SkyTopic } from "@/src/core";
import { dateText } from "./dates";

/**
 * Canvas painter for the Progress planisphere. ios/Sky.swift draws the same
 * picture natively, so keep sizes, colours and order in step.
 *
 * Age is star temperature: early ideas glow like embers, new ones are white
 * hot. The rim uses the same scale, which makes it the key. Readiness hues
 * appear on topic marks only.
 */
type RGB = [number, number, number];
export interface Tones {
	dark: boolean;
	disc: [string, string];
	ink: string;
	text: string;
	sub: string;
	age: RGB[];
	glow: RGB[];
	mark: Record<Exclude<ReadinessLevel, "unscored">, string>;
	next: string;
}
export interface Stage { width: number; height: number; x: number; y: number; r: number; band: number; tall: number }
/** `lessons` are in focus: one in a close-up, all of a subject, or none for the
 * whole sky. */
export interface Camera { x: number; y: number; zoom: number; lessons: readonly number[] }
export interface Frame {
	at: number;
	from: Camera;
	to: Camera;
	/** Progress of the flight between both cameras. */
	flight: number;
	/** New ideas flare while time moves. */
	flare: boolean;
	hover?: Hit;
	topic?: number;
	idea?: number;
	/** Search results. Everything else dims while they show. */
	found?: ReadonlySet<number>;
	held?: boolean;
}
export type Hit = { lesson: number; topic?: number; idea?: number };
/** The name of a subject or of one lesson, placed on the sky. */
interface Label { lessons: readonly number[]; lines: string[]; x: number; y: number }
/** Offsets from the star. */
interface Name { topic: number; lines: string[]; dx: number; dy: number; align: CanvasTextAlign }

/** Left, top, right, bottom. */
type Box = readonly [number, number, number, number];

const turn = Math.PI * 2;
const hex = (value: string): RGB => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16)) as RGB;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
/** Whether a line, given by its ends, passes through a box. */
function crosses([x1, y1, x2, y2]: Box, [left, top, right, bottom]: Box) {
	let from = 0, to = 1;
	for (const [step, room] of [[x1 - x2, x1 - left], [x2 - x1, right - x1], [y1 - y2, y1 - top], [y2 - y1, bottom - y1]] as const) {
		if (!step) { if (room < 0) return false; }
		else if (step < 0) from = Math.max(from, room / step);
		else to = Math.min(to, room / step);
	}
	return from < to;
}
const css = (c: RGB, alpha = 1) => `rgba(${c.map(Math.round).join()},${alpha})`;
function blend(stops: RGB[], t: number): RGB {
	const s = clamp(t, 0, 1) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(s));
	return stops[i]!.map((v, k) => lerp(v, stops[i + 1]![k]!, s - i)) as RGB;
}

const night = { age: ["#ad6338", "#d08a4e", "#eab983", "#f8e4c6", "#eaf2ff"].map(hex), glow: ["#93481d", "#b8713a", "#cd9a62", "#b9ab98", "#7fb0f2"].map(hex) };
const paper = { age: ["#bb8a58", "#9a6b48", "#6b5a5c", "#34466a", "#0f2a55"].map(hex), glow: ["#d8aa74", "#c99d78", "#ab9fa6", "#8398bd", "#6288c4"].map(hex) };

/** The disc follows the active theme, star colours only its mode. Mark
 * tones come from progress.css, which the charts beside the sky share. */
export function readTones(element: Element, scratch: CanvasRenderingContext2D): Tones {
	const style = getComputedStyle(element), dark = !element.ownerDocument.documentElement.classList.contains("light");
	const token = (name: string, fallback: string): RGB => {
		scratch.fillStyle = fallback;
		scratch.fillStyle = style.getPropertyValue(name).trim() || fallback;
		return hex(scratch.fillStyle);
	};
	const background = token("--background", dark ? "#141414" : "#ffffff"), foreground = token("--foreground", dark ? "#e6e6e6" : "#1a1a1a");
	const toward = (c: RGB, to: number, t: number) => css(c.map(v => lerp(v, to, t)) as RGB);
	const tone = (name: string) => css(token("--sky-" + name, dark ? "#ffffff" : "#15171c"));
	return { ...(dark ? night : paper), dark, ink: tone("ink"), next: tone("next"),
		mark: { confirmed: tone("confirmed"), recheck: tone("recheck"), weak: tone("weak") },
		disc: dark ? [toward(background, 0, 0.3), toward(background, 0, 0.52)] : [toward(background, 255, 0.7), toward(background, 255, 0.3)],
		text: css(foreground), sub: css(token("--muted-foreground", "#8d8d8d")) };
}

/** A wide view keeps the heading and the legend in the corners beside the
 * disc. Otherwise they stack above and below it. */
export function stageFor(width: number, height: number): Stage & { corner: boolean } {
	const shift = Math.min(72, Math.max(0, (width - height) / 2 - 20)), corner = Math.hypot(width / 2 + shift - 236, height / 2 - 128) > Math.min(width, height) / 2 - 8;
	const top = corner ? 0 : 96, room = Math.max(120, height - top - (corner ? 0 : 52)), half = Math.min(width, room) / 2 - 8;
	const band = clamp(half * 0.046, 12, 17), tall = clamp(half * 0.115, 22, 44);
	return { width, height, x: width / 2 + (corner ? shift : 0), y: top + room / 2, r: half - band - tall - 3, band, tall, corner };
}

export const wide: Camera = { x: 0, y: 0, zoom: 1, lessons: [] };
export function closeUp(sky: Sky, index: number): Camera {
	const l = sky.lessons[index]!, far = (p: { x: number; y: number }) => Math.hypot(p.x - l.x, p.y - l.y);
	const reach = Math.max(30, ...l.topics.map(far), ...sky.ideas.filter(i => i.lesson === index).map(far)) + 11;
	return { x: l.x, y: l.y, zoom: Math.max(1, sky.radius / reach), lessons: [index] };
}
export function subjectView(sky: Sky, { x, y, r, lessons }: SkySubject): Camera {
	return lessons.length > 1 ? { x, y, zoom: Math.max(1, sky.radius / r), lessons } : closeUp(sky, lessons[0]!);
}
const within = (camera: Camera, lesson: number) => !camera.lessons.length || camera.lessons.includes(lesson);

const ease = (t: number) => t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;

export class SkyPainter {
	private readonly labels: Label[];
	/** Session names for the subjects opened so far. */
	private readonly titles = new Map<Camera["lessons"], Label[]>();
	private readonly bulk: number[];
	/** 0 is the first day, 1 is today. */
	private readonly age: number[];
	private readonly links: { a: number; b: number; at: number; across: boolean }[];
	private grid?: { canvas: HTMLCanvasElement; sum: Float32Array; age: Float32Array; shown: number; image: ImageData };
	private readonly work: number[][];
	private readonly tallest: number;
	private named?: { key: string; names: Name[] };

	constructor(private readonly ctx: CanvasRenderingContext2D, readonly sky: Sky, readonly stage: Stage, readonly tones: Tones,
		private readonly fonts: { sans: string; serif: string }) {
		const end = Math.max(1, sky.today);
		this.age = sky.ideas.map(i => Math.floor(i.at) / end);
		this.links = sky.links.map(([a, b]) => ({ a, b, at: Math.max(sky.ideas[a]!.at, sky.ideas[b]!.at), across: sky.ideas[a]!.lesson !== sky.ideas[b]!.lesson }));
		this.bulk = sky.ideas.map(i => 0.58 + 0.25 * Math.sqrt(i.size));
		this.work = sky.lessons.map(l => { const days: number[] = []; for (const [slot, n] of l.work) days[slot] = n; return days; });
		this.tallest = Math.max(1, ...sky.slots.map(([ideas, answers]) => ideas + answers));
		this.labels = this.placeLabels(wide, sky.subjects);
	}

	/** Lens for a frame. Star sizes grow slower than the distances between them. */
	private lens({ from, to, flight }: Frame) {
		const t = ease(flight), zoom = Math.exp(lerp(Math.log(from.zoom), Math.log(to.zoom), t));
		// The close-up moves across the screen at an even pace, in and out.
		const s = to.zoom >= from.zoom ? 1 - (1 - t) * from.zoom / zoom : t * to.zoom / zoom;
		const x = lerp(from.x, to.x, s), y = lerp(from.y, to.y, s), { stage, sky } = this, k = stage.r / sky.radius * 0.97 * zoom;
		const unit = (stage.r / 160) ** 0.85 * clamp((260 / sky.radius) ** 0.6, 0.45, 1.6);
		return { t, x, y, zoom, k, size: unit * zoom ** 0.52, line: unit * zoom ** 0.4,
			X: (v: number) => stage.x + (v - x) * k, Y: (v: number) => stage.y + (v - y) * k,
			/** How far this is into a subject or lesson, and into a lesson alone. */
			deep: lerp(Number(from.lessons.length > 0), Number(to.lessons.length > 0), t),
			near: lerp(Number(from.lessons.length === 1), Number(to.lessons.length === 1), t),
			clear: (lesson: number) => lerp(within(from, lesson) ? 1 : 0.14, within(to, lesson) ? 1 : 0.14, t) };
	}

	/** Where an interrupted flight has got to. */
	camera(frame: Frame): Camera {
		const { x, y, zoom } = this.lens(frame);
		return { x, y, zoom, lessons: frame.to.lessons };
	}

	draw(frame: Frame) {
		const { ctx, sky, stage, tones } = this, lens = this.lens(frame), { X, Y, size, line, clear, near } = lens, { at } = frame;
		ctx.clearRect(0, 0, stage.width, stage.height);
		ctx.save();
		const paint = ctx.createRadialGradient(stage.x, stage.y, 0, stage.x, stage.y, stage.r);
		paint.addColorStop(0, tones.disc[0]);
		paint.addColorStop(1, tones.disc[1]);
		ctx.beginPath();
		ctx.arc(stage.x, stage.y, stage.r, 0, turn);
		ctx.fillStyle = paint;
		ctx.fill();
		ctx.save();
		ctx.clip();

		const glow = this.glow(at), half = sky.radius * 1.12, rest = frame.found ? 0.3 : 1;
		ctx.imageSmoothingQuality = "high";
		ctx.globalCompositeOperation = tones.dark ? "lighter" : "multiply";
		ctx.globalAlpha = lerp(1, 0.8, near) * (frame.found ? 0.5 : 1);
		ctx.drawImage(glow, X(-half), Y(-half), 2 * half * lens.k, 2 * half * lens.k);
		ctx.globalCompositeOperation = "source-over";

		// The rim lights the edge of the disc, like glass.
		const edge = ctx.createRadialGradient(stage.x, stage.y, stage.r * 0.8, stage.x, stage.y, stage.r), air: RGB = tones.dark ? [146, 178, 226] : [70, 74, 92];
		for (const [stop, a] of [[0, 0], [0.55, 0.22], [1, 1]] as const) edge.addColorStop(stop, css(air, a * (tones.dark ? 0.13 : 0.1)));
		ctx.globalAlpha = 1;
		ctx.fillStyle = edge;
		ctx.fillRect(stage.x - stage.r, stage.y - stage.r, stage.r * 2, stage.r * 2);

		// Borders between subjects, as on a star atlas
		if (lens.deep < 1) {
			ctx.setLineDash([3, 3.5]);
			ctx.strokeStyle = tones.text;
			ctx.lineWidth = 0.8;
			ctx.globalAlpha = 0.34 * (1 - lens.deep) * rest;
			ctx.beginPath();
			for (const [x1, y1, x2, y2] of sky.borders) { ctx.moveTo(X(x1), Y(y1)); ctx.lineTo(X(x2), Y(y2)); }
			ctx.stroke();
			ctx.setLineDash([]);
		}

		// Reasoning chains
		ctx.lineWidth = 0.42 * line;
		for (const across of [false, true]) for (const link of this.links) {
			if (link.across !== across || link.at > at) continue;
			ctx.globalAlpha = Math.min(clear(sky.ideas[link.a]!.lesson), clear(sky.ideas[link.b]!.lesson)) * (tones.dark ? 0.15 : 0.18) * rest;
			this.chain(link, lens);
		}

		// The plan. Solid once both ends have started.
		ctx.lineCap = "round";
		const star = 2.25 * size, ring = star * lerp(0.66, 0.98, near);
		sky.lessons.forEach((l, index) => {
			if (l.at > at) return;
			for (const [from, to] of l.edges) {
				const a = l.topics[from]!, b = l.topics[to]!, lit = levelAt(a, at) && levelAt(b, at);
				const dx = X(b.x) - X(a.x), dy = Y(b.y) - Y(a.y), d = Math.hypot(dx, dy) || 1, cut = Math.min(star * 2, d / 3);
				ctx.setLineDash(lit ? [] : [0.1, 2.7 * line]);
				ctx.strokeStyle = lit ? tones.text : tones.sub;
				ctx.lineWidth = (lit ? 0.62 : 0.72) * line;
				ctx.globalAlpha = clear(index) * (lit ? 0.62 : 0.6) * rest;
				ctx.beginPath();
				ctx.moveTo(X(a.x) + dx / d * cut, Y(a.y) + dy / d * cut);
				ctx.lineTo(X(b.x) - dx / d * cut, Y(b.y) - dy / d * cut);
				ctx.stroke();
			}
		});
		ctx.setLineDash([]);

		for (let i = 0; i < sky.ideas.length; i++) {
			const idea = sky.ideas[i]!;
			if (idea.at > at) break;
			const flare = frame.flare ? Math.max(0, 1 - (at - idea.at) / Math.max(2, sky.today * 0.06)) : 0, r = this.bulk[i]! * size * (1 + flare * 1.6);
			const found = frame.found?.has(i);
			ctx.globalAlpha = found ? 1 : clear(idea.lesson) * rest;
			this.light(i, found ? r * 1.7 : r, lens);
			if (found && tones.dark) this.halo(X(idea.x), Y(idea.y), r * 6, "rgba(255,255,255,1)", 0.4);
			if (flare > 0.03 && tones.dark) this.halo(X(idea.x), Y(idea.y), r * 6, "rgba(255,255,255,1)", flare * 0.5);
		}

		sky.lessons.forEach((l, index) => {
			if (l.at > at) return;
			ctx.globalAlpha = clear(index) * rest;
			for (const topic of l.topics) this.mark(X(topic.x), Y(topic.y), star, ring, levelAt(topic, at), line);
		});

		const over = frame.hover?.topic === undefined && frame.hover?.idea === undefined ? frame.hover?.lesson : undefined;
		this.paintLabels(this.labels, lens, at, 1 - lens.deep, over);
		for (const camera of frame.from.lessons === frame.to.lessons ? [frame.to] : [frame.from, frame.to])
			if (camera.lessons.length > 1) this.paintLabels(this.titlesFor(camera), lens, at, frame.from.lessons === frame.to.lessons ? 1 : camera === frame.to ? lens.t : 1 - lens.t, over);
		if (frame.to.lessons.length === 1 && near > 0.6) this.nameTopics(frame.to.lessons[0]!, lens, at, (near - 0.6) / 0.4, star, ring, frame.idea !== undefined);
		this.point(frame, lens, star);
		ctx.restore();
		this.dial(frame, lens.t);
		ctx.restore();
	}

	private chain({ a, b, across }: { a: number; b: number; across: boolean }, { X, Y }: ReturnType<SkyPainter["lens"]>) {
		const { ctx } = this, from = this.sky.ideas[a]!, to = this.sky.ideas[b]!;
		ctx.strokeStyle = this.tones.text;
		ctx.beginPath();
		ctx.moveTo(X(from.x), Y(from.y));
		if (across) ctx.quadraticCurveTo(X((from.x + to.x) * 0.38), Y((from.y + to.y) * 0.38), X(to.x), Y(to.y));
		else ctx.lineTo(X(to.x), Y(to.y));
		ctx.stroke();
	}

	private light(index: number, r: number, { X, Y }: ReturnType<SkyPainter["lens"]>) {
		const { ctx } = this, idea = this.sky.ideas[index]!;
		ctx.fillStyle = css(blend(this.tones.age, this.age[index]!));
		ctx.beginPath();
		ctx.arc(X(idea.x), Y(idea.y), r, 0, turn);
		ctx.fill();
	}

	/** What the pointer or the open page is about, drawn above the names. */
	private point(frame: Frame, lens: ReturnType<SkyPainter["lens"]>, star: number) {
		const { ctx, sky, tones } = this, { X, Y, size, line } = lens, radius = (i: number) => this.bulk[i]! * size;
		const circle = (p: { x: number; y: number }, r: number) => {
			ctx.strokeStyle = tones.text;
			ctx.lineWidth = 1.4;
			ctx.beginPath();
			ctx.arc(X(p.x), Y(p.y), r, 0, turn);
			ctx.stroke();
		};
		const { idea, hover } = frame, topic = sky.lessons[frame.to.lessons[0] ?? -1]?.topics[frame.topic ?? -1];
		ctx.globalAlpha = lens.near;
		if (idea !== undefined && sky.ideas[idea]!.at <= frame.at) {
			ctx.lineWidth = 0.6 * line;
			const links = this.links.filter(l => (l.a === idea || l.b === idea) && l.at <= frame.at);
			for (const link of links) this.chain(link, lens);
			for (const i of new Set([idea, ...links.flatMap(l => [l.a, l.b])])) this.light(i, radius(i) * (i === idea ? 1.3 : 1.1), lens);
			circle(sky.ideas[idea]!, radius(idea) * 1.3 + 4);
		}
		if (topic) circle(topic, star * 2.5);
		ctx.globalAlpha = 1;
		if (hover?.idea !== undefined && hover.idea !== idea) circle(sky.ideas[hover.idea]!, radius(hover.idea) + 3.5);
		const over = hover?.topic === undefined ? undefined : sky.lessons[hover.lesson]!.topics[hover.topic];
		if (over && over !== topic) circle(over, star * 2.5);
	}

	/** Blue ring for the next check, shown with its lesson. */
	private ringNext(topic: SkyTopic, lens: ReturnType<SkyPainter["lens"]>, star: number, alpha: number) {
		const { ctx } = this;
		ctx.globalAlpha = alpha;
		ctx.strokeStyle = this.tones.next;
		ctx.lineWidth = 1.1 * lens.line;
		ctx.beginPath();
		ctx.arc(lens.X(topic.x), lens.Y(topic.y), star * 2.6, 0, turn);
		ctx.stroke();
	}

	private halo(x: number, y: number, r: number, colour: string, alpha: number) {
		const { ctx } = this, fade = ctx.createRadialGradient(x, y, 0, x, y, r);
		for (const [stop, a] of [[0, 1], [0.3, 0.32], [1, 0]] as const) fade.addColorStop(stop, colour.replace(/[\d.]+\)$/, a + ")"));
		const before = ctx.globalAlpha;
		ctx.globalAlpha = before * alpha;
		ctx.globalCompositeOperation = "lighter";
		ctx.fillStyle = fade;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, turn);
		ctx.fill();
		ctx.globalCompositeOperation = "source-over";
		ctx.globalAlpha = before;
	}

	private mark(x: number, y: number, r: number, ring: number, level: ReadinessLevel | undefined, line: number) {
		const { ctx, tones } = this;
		const disc = (radius: number, fill?: string, stroke?: string, width = 0.7 * line) => {
			ctx.beginPath();
			ctx.arc(x, y, radius, 0, turn);
			if (fill) { ctx.fillStyle = fill; ctx.fill(); }
			if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
		};
		if (!level) {
			disc(ring, tones.disc[1]);
			const before = ctx.globalAlpha;
			ctx.globalAlpha = before * 0.66;
			disc(ring, undefined, tones.sub, 0.6 * line);
			ctx.globalAlpha = before;
			return;
		}
		const colour = level === "unscored" ? tones.ink : tones.mark[level];
		if (tones.dark) this.halo(x, y, r * 5, colour, 0.5);
		if (level === "confirmed") {
			ctx.beginPath();
			for (let i = 0; i < 8; i++) {
				const a = i * turn / 8 - turn / 4, reach = i % 2 ? r * 0.8 : r * 2.9;
				ctx.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
			}
			ctx.closePath();
			ctx.fillStyle = colour;
			ctx.fill();
		}
		disc(r, colour);
		if (level === "weak") disc(r * 1.85, undefined, colour);
		// An open ring asks for another look, also without colour.
		if (level === "recheck") {
			ctx.beginPath();
			ctx.arc(x, y, r * 1.85, 0, turn * 0.75);
			ctx.strokeStyle = colour;
			ctx.lineWidth = 0.7 * line;
			ctx.stroke();
		}
	}

	/** Tone-mapped density of recorded ideas, tinted by their mean age. */
	private glow(at: number) {
		const { sky, tones } = this, n = 300, half = sky.radius * 1.12, scale = n / (2 * half), sigma = 8.6 * scale, span = Math.ceil(sigma * 3.2);
		if (!this.grid) {
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = n;
			this.grid = { canvas, sum: new Float32Array(n * n), age: new Float32Array(n * n), shown: 0, image: new ImageData(n, n) };
		}
		const { grid } = this, later = sky.ideas.findIndex(i => i.at > at), count = later < 0 ? sky.ideas.length : later;
		if (count === grid.shown) return grid.canvas;
		const add = (index: number, sign: number) => {
			const idea = sky.ideas[index]!, px = n / 2 + idea.x * scale, py = n / 2 + idea.y * scale, age = this.age[index]!;
			for (let y = Math.max(0, Math.floor(py - span)); y <= Math.min(n - 1, py + span); y++)
				for (let x = Math.max(0, Math.floor(px - span)); x <= Math.min(n - 1, px + span); x++) {
					const v = sign * Math.exp(-((x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2) / (2 * sigma * sigma)), cell = y * n + x;
					grid.sum[cell]! += v;
					grid.age[cell]! += v * age;
				}
		};
		if (!count) { grid.sum.fill(0); grid.age.fill(0); }
		else if (count > grid.shown) for (let i = grid.shown; i < count; i++) add(i, 1);
		else for (let i = count; i < grid.shown; i++) add(i, -1);
		grid.shown = count;
		const ramp = Array.from({ length: 65 }, (_, i) => blend(tones.glow, i / 64)), strength = 255 * (tones.dark ? 0.62 : 0.4), { data } = grid.image;
		for (let i = 0; i < n * n; i++) {
			const v = grid.sum[i]!;
			if (v < 0.004) { data[i * 4 + 3] = 0; continue; }
			const colour = ramp[clamp(Math.round(grid.age[i]! / v * 64), 0, 64)]!;
			data[i * 4] = colour[0];
			data[i * 4 + 1] = colour[1];
			data[i * 4 + 2] = colour[2];
			data[i * 4 + 3] = strength * Math.min(1, Math.log1p(v * 1.5) / 3.434) ** 1.25;
		}
		grid.canvas.getContext("2d")!.putImageData(grid.image, 0, 0);
		return grid.canvas;
	}

	private wrap(text: string, width: number, most: number) {
		const { ctx } = this, lines = [""], fits = (s: string) => ctx.measureText(s).width <= width;
		for (const word of text.split(/\s+/)) {
			const longer = (lines.at(-1) + " " + word).trim();
			if (lines.at(-1) && lines.length < most && !fits(longer)) lines.push(word);
			else lines[lines.length - 1] = longer;
		}
		let last = lines.at(-1)!;
		if (!fits(last)) {
			while (last.length > 1 && !fits(last + "…")) last = last.slice(0, -1).replace(/[\s,.;:–-]+$/, "");
			lines[lines.length - 1] = last + "…";
		}
		return lines;
	}

	private get labelSize() { return clamp(this.stage.r * 0.041, 11, 14.5); }
	private labelFont() { return `italic 500 ${this.labelSize}px ${this.fonts.serif}`; }

	private titlesFor(view: Camera) {
		let titles = this.titles.get(view.lessons);
		if (!titles) this.titles.set(view.lessons, titles = this.placeLabels(view, view.lessons.map(i => ({ name: this.sky.lessons[i]!.title, lessons: [i] }))));
		return titles;
	}

	/** Names sit just above their constellations, clear of stars, of borders and
	 * of each other. Without room there, they move within their own area, and
	 * cross its border last. Crowded skies drop the names that are left. */
	private placeLabels(view: Camera, named: Pick<SkySubject, "name" | "lessons">[]): Label[] {
		const { ctx, sky, stage } = this, { X, Y, k } = this.lens({ at: 0, from: view, to: view, flight: 1, flare: false }), size = this.labelSize;
		ctx.save();
		ctx.font = this.labelFont();
		const stars = [...sky.ideas.map(i => [X(i.x), Y(i.y), 0.6] as const),
			...sky.lessons.flatMap(l => l.topics.map(t => [X(t.x), Y(t.y), t.steps.length ? 12 : 1.2] as const))];
		const borders = view.lessons.length ? [] : sky.borders.map(([x1, y1, x2, y2]) => [X(x1), Y(y1), X(x2), Y(y2)] as const);
		const weight = ({ lessons }: { lessons: readonly number[] }) => lessons.reduce((sum, i) => {
			const { topics } = sky.lessons[i]!;
			return sum + topics.filter(t => t.steps.length).length + (topics.length ? 0 : -1);
		}, 0);
		const place = ({ name, lessons }: typeof named[number], taken: Box[]) => {
			const own = lessons.flatMap((i): { x: number; y: number }[] => sky.lessons[i]!.topics.length ? sky.lessons[i]!.topics : sky.ideas.filter(idea => idea.lesson === i));
			const xs = own.map(p => X(p.x)), ys = own.map(p => Y(p.y)), left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
			const rooms = lessons.map(i => { const { x, y, r } = sky.lessons[i]!; return { x: X(x), y: Y(y), r: r * k + size }; });
			const close = stars.filter(([x, y]) => rooms.some(room => Math.hypot(x - room.x, y - room.y) < room.r + size * 6));
			const outside = (x: number, y: number) => !lessons.includes(lessonAt(sky, view.x + (x - stage.x) / k, view.y + (y - stage.y) / k));
			const texts = ([[size * 11, 0], [size * 8, 1.5], [size * 6, 2]] as const).map(([width, extra]) => {
				const lines = this.wrap(name, width, 2);
				// A cut name says less, so it has to save more stars.
				return { lines, w: Math.max(...lines.map(s => ctx.measureText(s).width)), h: lines.length * size * 1.14,
					extra: extra + (lines.at(-1)!.endsWith("…") ? 60 * (1 - lines.join(" ").length / name.length) : 0) };
			});
			let best: { cost: number; label: Label; box: Box } | undefined;
			for (const beside of [true, false]) for (const { lines, w, h, extra } of !beside && best && best.cost < 9 ? [] : texts) {
				const spots: [number, number, number][] = [];
				if (beside) {
					for (const lift of [size * 0.6, size * 1.1]) for (const shift of [0, -0.22, 0.22, -0.45, 0.45]) {
						spots.push([(left + right) / 2 + shift * (right - left), top - lift - h / 2, Math.abs(shift) * 2]);
						spots.push([(left + right) / 2 + shift * (right - left), bottom + lift + h / 2, 2.5 + Math.abs(shift) * 2]);
					}
					for (const p of own) spots.push([X(p.x), Y(p.y) - h / 2 - size * 0.75, 3.5], [X(p.x), Y(p.y) + h / 2 + size * 0.75, 4.5]);
				} else for (const { x, y, r } of rooms) for (let dx = -r; dx <= r; dx += size * 1.2) for (let dy = -r; dy <= r; dy += size * 0.8) spots.push([x + dx, y + dy, 6]);
				for (const [cx, cy, cost] of spots) {
					const reach = Math.max(Math.abs(cy - h / 2 - stage.y), Math.abs(cy + h / 2 - stage.y)), room = Math.sqrt(Math.max(0, (stage.r * 0.965) ** 2 - reach ** 2)) - w / 2;
					if (room < 0) continue;
					const x = clamp(cx, stage.x - room, stage.x + room), box: Box = [x - w / 2 - 3, cy - h / 2 - 1, x + w / 2 + 3, cy + h / 2 + 1];
					const overlap = (b: Box, gap = 0) => box[0] < b[2] && box[2] > b[0] && box[1] - gap < b[3] && box[3] + gap > b[1];
					let total = cost + extra + Math.abs(x - cx) / 10;
					for (const [sx, sy, cost] of close) if (sx > box[0] - 2 && sx < box[2] + 2 && sy > box[1] - 2 && sy < box[3] + 2) total += cost;
					// Two names on top of each other would read as one.
					for (const other of taken) if (overlap(other, size)) total += overlap(other) ? 80 : 12;
					if (best && total >= best.cost) continue;
					if (borders.some(line => crosses(line, box))) total += 6;
					for (const end of [x - w / 2, x + w / 2]) if (outside(end, cy)) total += 6;
					// In a neighbour's area it would name the wrong one.
					if ((!best || total < best.cost) && !outside(x, cy)) best = { cost: total, label: { lessons, lines, x: view.x + (x - stage.x) / k, y: view.y + (cy - stage.y) / k }, box };
				}
			}
			return best;
		};
		// A name without room goes first in the next try.
		let order = [...named].sort((a, b) => weight(b) - weight(a)), labels: Label[] = [];
		for (let tries = 0; tries < 4; tries++) {
			const taken: Box[] = [], found: Label[] = [], missed: typeof order = [];
			for (const next of order) {
				const best = place(next, taken);
				if (best && best.cost < 80) { found.push(best.label); taken.push(best.box); } else missed.push(next);
			}
			if (found.length > labels.length) labels = found;
			if (!missed.length) break;
			order = [...missed, ...order.filter(next => !missed.includes(next))];
		}
		ctx.restore();
		return labels;
	}

	private write(lines: string[], x: number, y: number, size: number, halo: number) {
		const { ctx, tones } = this, alpha = ctx.globalAlpha;
		ctx.strokeStyle = tones.disc[1];
		lines.forEach((text, i) => {
			const row = y + (i - (lines.length - 1) / 2) * size * 1.14;
			// Two faint outlines fade into the glow behind the words.
			for (const [width, strength] of [[1.7, 0.3], [0.9, 0.5]] as const) {
				ctx.globalAlpha = alpha * strength;
				ctx.lineWidth = halo * width;
				ctx.strokeText(text, x, row);
			}
			ctx.globalAlpha = alpha;
			ctx.fillText(text, x, row);
		});
	}

	private paintLabels(labels: Label[], lens: ReturnType<SkyPainter["lens"]>, at: number, alpha: number, hover?: number) {
		if (alpha < 0.1) return;
		const { ctx, sky, tones } = this, size = this.labelSize;
		ctx.font = this.labelFont();
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.lineJoin = "round";
		ctx.fillStyle = tones.text;
		for (const { lessons, lines, x, y } of labels) {
			const from = Math.min(...lessons.map(i => sky.lessons[i]!.at)), age = clamp((at - from) / Math.max(0.5, sky.today * 0.02), 0, 1);
			ctx.globalAlpha = alpha ** 2 * age * (hover === undefined ? 0.86 : lessons.includes(hover) ? 1 : 0.5);
			if (ctx.globalAlpha >= 0.01) this.write(lines, lens.X(x), lens.Y(y), size, size * 0.42);
		}
	}

	/** Finds room beside the started topics of one lesson, once per close-up. */
	private placeNames(index: number, at: number): Name[] {
		const { ctx, sky, stage } = this, { topics, next } = sky.lessons[index]!, started = topics.map(t => !!levelAt(t, at)), key = index + "/" + started.filter(Boolean).length;
		if (this.named?.key === key) return this.named.names;
		const view = closeUp(sky, index), lens = this.lens({ at, from: view, to: view, flight: 1, flare: false }), star = 2.25 * lens.size, size = this.nameSize;
		const stars = topics.map(t => [lens.X(t.x), lens.Y(t.y)] as const);
		const rank = (i: number) => topics[i]!.id === next ? 0 : topics[i]!.level !== "unscored" ? 1 : 2;
		const place = (i: number, taken: Box[]) => {
			const topic = topics[i]!, [sx, sy] = stars[i]!, gap = star * (topic.id === next ? 2.6 : topic.level === "confirmed" ? 2.8 : 1.9) + 6;
			let best: { cost: number; name: Name; box: Box } | undefined;
			for (const [width, rows, extra] of [[size * 11, 2, 0], [size * 8, 3, 1]] as const) {
				const lines = this.wrap(topic.title, width, rows), w = Math.max(...lines.map(s => ctx.measureText(s).width)), h = lines.length * size * 1.16;
				// Beside the star, above, below, then its corners
				([[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 1], [-1, -1], [-1, 1]] as const).forEach(([across, down], turn) => {
					const dx = across * gap * (down ? 0.55 : 1), dy = down * (h / 2 + (across ? gap * 0.4 : gap - 3));
					const left = sx + dx - w * (1 - across) / 2, y = sy + dy, box = [left - 2, y - h / 2 - 1, left + w + 2, y + h / 2 + 1] as const;
					if (Math.hypot(Math.max(stage.x - box[0], box[2] - stage.x), Math.max(stage.y - box[1], box[3] - stage.y)) > stage.r * 0.975) return;
					if (taken.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
					let cost = extra + turn / 4 + (lines.at(-1)!.endsWith("…") ? 2 : 0);
					stars.forEach(([x, y], k) => {
						if (k !== i && x + star * 1.5 > box[0] && x - star * 1.5 < box[2] && y + star * 1.5 > box[1] && y - star * 1.5 < box[3]) cost += started[k] ? 10 : 1.5;
					});
					if (cost < (best?.cost ?? 8)) best = { cost, box, name: { topic: i, lines, dx, dy, align: across ? across > 0 ? "left" : "right" : "center" } };
				});
			}
			return best;
		};
		// A name without room goes first in the next try.
		let order = topics.flatMap((_, i) => started[i] ? [i] : []).sort((a, b) => rank(a) - rank(b) || a - b), names: Name[] = [];
		for (let tries = 0; tries < 5; tries++) {
			const taken: Box[] = [], found: Name[] = [], missed: number[] = [];
			for (const i of order) {
				const spot = place(i, taken);
				if (spot) { found.push(spot.name); taken.push(spot.box); } else missed.push(i);
			}
			if (found.length > names.length) names = found;
			if (!missed.length) break;
			order = [...missed, ...order.filter(i => !missed.includes(i))];
		}
		this.named = { key, names };
		return names;
	}
	private get nameSize() { return clamp(this.stage.r * 0.036, 10.5, 12.5); }
	/** Started topics carry their name. The rest carry their plan number, which
	 * matches the list beside the sky. */
	private nameTopics(index: number, lens: ReturnType<SkyPainter["lens"]>, at: number, alpha: number, star: number, ring: number, quiet: boolean) {
		const { ctx, tones, fonts, nameSize: size } = this, { X, Y } = lens, { topics, next: soon } = this.sky.lessons[index]!, next = topics.find(t => t.id === soon);
		if (next) this.ringNext(next, lens, star, alpha);
		ctx.textBaseline = "middle";
		ctx.textAlign = "center";
		ctx.lineJoin = "round";
		ctx.globalAlpha = alpha;
		ctx.fillStyle = tones.sub;
		ctx.font = `600 ${Math.min(size * 0.86, ring * 1.12)}px ${fonts.sans}`;
		if (ring > 6) topics.forEach((t, i) => { if (!levelAt(t, at)) ctx.fillText(String(i + 1), X(t.x), Y(t.y) + 0.5); });
		ctx.fillStyle = quiet ? tones.sub : tones.text;
		ctx.font = `500 ${size}px ${fonts.sans}`;
		for (const { topic, lines, dx, dy, align } of this.placeNames(index, at)) {
			ctx.textAlign = align;
			ctx.globalAlpha = alpha;
			this.write(lines, X(topics[topic]!.x) + dx, Y(topics[topic]!.y) + dy, size, 3.6);
		}
	}

	private arcText(text: string, angle: number, radius: number, spacing: number) {
		const { ctx, stage } = this, widths = [...text].map(c => ctx.measureText(c).width + spacing), total = widths.reduce((s, w) => s + w, 0) - spacing;
		const way = Math.sin(angle) > 0.02 ? -1 : 1;
		let a = angle - way * total / 2 / radius;
		[...text].forEach((letter, i) => {
			const step = widths[i]! / 2 / radius;
			a += way * step;
			ctx.save();
			ctx.translate(stage.x + Math.cos(a) * radius, stage.y + Math.sin(a) * radius);
			ctx.rotate(a + way * turn / 4);
			ctx.fillText(letter, 0, 0);
			ctx.restore();
			a += way * step;
		});
	}

	/** The rim is the calendar: one mark per slot, as long as the work saved in
	 * it. Only the share of the lessons in focus stays lit. */
	private dial(frame: Frame, t: number) {
		const { ctx, sky, stage, tones, fonts } = this, { x, y, r, band, tall } = stage, outer = r + band, foot = outer + 3;
		const angle = (slot: number) => dialAngle(sky, slot), on = (a: number, radius: number) => [x + Math.cos(a) * radius, y + Math.sin(a) * radius] as const;
		const spoke = (a: number, from: number, to: number) => { ctx.beginPath(); ctx.moveTo(...on(a, from)); ctx.lineTo(...on(a, to)); ctx.stroke(); };
		const strip = (from: number, to: number, alpha: number, fill: string | CanvasGradient = tones.text) => {
			ctx.beginPath();
			ctx.arc(x, y, outer, angle(from), angle(to));
			ctx.arc(x, y, r, angle(to), angle(from), true);
			ctx.closePath();
			ctx.globalAlpha = alpha;
			ctx.fillStyle = fill;
			ctx.fill();
		};
		ctx.lineCap = "butt";
		strip(0, sky.size, 0.045);
		// The days so far carry the colour scale of the ideas learned in them.
		const scale = ctx.createConicGradient(angle(0), x, y), whole = (angle(sky.today + 1) - angle(0)) / turn;
		tones.age.forEach((colour, i) => scale.addColorStop(whole * i / (tones.age.length - 1), css(colour)));
		strip(0, Math.max(0.01, frame.at), 0.2, scale);
		ctx.strokeStyle = tones.text;
		ctx.globalAlpha = 0.24;
		ctx.lineWidth = 0.9;
		ctx.beginPath();
		ctx.arc(x, y, r, 0, turn);
		ctx.stroke();

		// Month names, or years once a slot covers four weeks. The date on a
		// pin stands in for the name it would cross.
		ctx.font = `600 ${band * 0.58}px ${fonts.sans}`;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		const years = sky.unit > 7, name = (d: Date) => years ? String(d.getFullYear()) : dateText(d, { month: "short" }).toUpperCase();
		let begin = 0;
		for (let slot = 1; slot <= sky.size; slot++) {
			const before = slotDate(sky, slot - 1), now = slotDate(sky, slot);
			if (slot < sky.size && (years ? now.getFullYear() === before.getFullYear() : now.getMonth() === before.getMonth())) continue;
			const text = name(before), room = (ctx.measureText(text).width * 1.25 + 6) / r, middle = (angle(begin) + angle(slot)) / 2;
			ctx.fillStyle = tones.sub;
			ctx.globalAlpha = 1;
			if (angle(slot) - angle(begin) > room && !sky.marks.some(m => Math.abs(angle(m.slot + 0.5) - middle) < room / 2)) this.arcText(text, middle, r + band / 2, band * 0.14);
			ctx.globalAlpha = 0.24;
			ctx.lineWidth = 0.7;
			if (slot < sky.size) spoke(angle(slot), r, outer);
			begin = slot;
		}

		const width = clamp(turn / sky.size * foot * 0.42, 1, 3.6), share = ({ lessons }: Camera, slot: number, all: number) => lessons.length ? lessons.reduce((sum, i) => sum + (this.work[i]![slot] ?? 0), 0) : all;
		for (let slot = 0; slot < sky.size; slot++) {
			const a = angle(slot + 0.5), [ideas, answers] = sky.slots[slot] ?? [0, 0], all = ideas + answers;
			if (!all) {
				ctx.strokeStyle = tones.sub;
				ctx.globalAlpha = slot <= sky.today ? 0.6 : 0.34;
				ctx.lineWidth = 0.8;
				spoke(a, foot, foot + 2.4);
				continue;
			}
			const length = (n: number) => n && Math.max(3, n / this.tallest * tall), own = lerp(length(share(frame.from, slot, all)), length(share(frame.to, slot, all)), t);
			const past = slot < frame.at;
			ctx.strokeStyle = css(blend(tones.age, slot / Math.max(1, sky.today)));
			ctx.lineWidth = width;
			ctx.globalAlpha = 0.2;
			spoke(a, foot, foot + length(all));
			ctx.globalAlpha = 1;
			if (past && own > 0.5) spoke(a, foot, foot + own);
		}

		// Target dates
		const small = clamp(band * 0.72, 10.5, 12);
		ctx.font = `600 ${small}px ${fonts.sans}`;
		let last = -Infinity;
		for (const mark of sky.marks) {
			const { lessons } = frame.to, mine = !lessons.length || lessons.some(i => mark.lessons.includes(sky.lessons[i]!.id)), a = angle(mark.slot + 0.5), tip = on(a, foot + 9), side = Math.cos(a);
			ctx.globalAlpha = mine ? 1 : lerp(1, 0.25, t);
			ctx.strokeStyle = ctx.fillStyle = tones.text;
			ctx.lineWidth = 1.1;
			spoke(a, r, foot + 8);
			ctx.beginPath();
			ctx.arc(...tip, 2.4, 0, turn);
			ctx.fill();
			if ((a - last) * foot < 38) continue;
			last = a;
			const text = dateText(new Date(mark.date + "T12:00:00"), { day: "numeric", month: "short" });
			const [tx, ty] = on(a, foot + 16), w = ctx.measureText(text).width, beside = side < 0 ? tx - w : tx, x = clamp(beside, 2, stage.width - w - 2);
			// Without room beside its pin, the date steps aside.
			const y = Math.abs(x - beside) < 4 ? ty : tip[1] + (Math.sin(a) < 0 ? -small : small);
			ctx.textAlign = "left";
			ctx.fillText(text, x, clamp(y, 8, stage.height - 8));
		}

		const knob = Math.min(11, band * 0.78) * (frame.held ? 1.2 : 1), [kx, ky] = on(angle(Math.min(sky.size, frame.at)), r + band / 2);
		ctx.globalAlpha = 1;
		ctx.save();
		ctx.shadowColor = tones.dark ? "rgba(0,0,0,.7)" : "rgba(60,40,10,.35)";
		ctx.shadowBlur = 6;
		ctx.shadowOffsetY = 1;
		ctx.fillStyle = "#ffffff";
		ctx.beginPath();
		ctx.arc(kx, ky, knob, 0, turn);
		ctx.fill();
		ctx.restore();
		ctx.fillStyle = "#15171c";
		ctx.beginPath();
		ctx.arc(kx, ky, knob * 0.3, 0, turn);
		ctx.fill();
	}

	/** What a pointer touches. Stars win over the area around them. */
	hit(px: number, py: number, camera: Camera, at: number): Hit | "dial" | undefined {
		const { sky, stage } = this, away = Math.hypot(px - stage.x, py - stage.y);
		if (away > stage.r + stage.band + stage.tall + 6) return;
		if (away > stage.r - 5) return "dial";
		const { X, Y, size, k } = this.lens({ at, from: camera, to: camera, flight: 1, flare: false });
		let found: Hit | undefined, nearest = Infinity;
		const offer = (hit: Hit, x: number, y: number, reach: number) => {
			const d = Math.hypot(X(x) - px, Y(y) - py);
			if (d < reach && d - reach * 0.3 < nearest) { nearest = d - reach * 0.3; found = hit; }
		};
		sky.ideas.forEach((i, idea) => { if (i.at <= at && within(camera, i.lesson)) offer({ lesson: i.lesson, idea }, i.x, i.y, 7); });
		sky.lessons.forEach((l, lesson) => { if (l.at <= at && within(camera, lesson)) l.topics.forEach((t, topic) => offer({ lesson, topic }, t.x, t.y, Math.max(8, 4 * size))); });
		if (found || camera.lessons.length === 1) return found;
		const lesson = lessonAt(sky, camera.x + (px - stage.x) / k, camera.y + (py - stage.y) / k);
		// From afar the whole area answers, as soon as one of its lessons is there.
		const area = camera.lessons.length ? [lesson] : sky.subjects.find(s => s.lessons.includes(lesson))!.lessons;
		return within(camera, lesson) && area.some(i => sky.lessons[i]!.at <= at) ? { lesson } : undefined;
	}

	place(hit: Hit, camera: Camera): [number, number] {
		const { X, Y } = this.lens({ at: 0, from: camera, to: camera, flight: 1, flare: false }), l = this.sky.lessons[hit.lesson]!;
		const p = hit.idea !== undefined ? this.sky.ideas[hit.idea]! : hit.topic !== undefined ? l.topics[hit.topic]! : l;
		return [X(p.x), Y(p.y)];
	}
}
