/**
 * The name line of a book page: the strip at its top in which the pen
 * writes the chapter's name. The iPad app reads the writing, and printed
 * text takes its place. Pure geometry in logical page units, unit-tested
 * directly.
 */

import { PAGE_WIDTH, intersects, strokeBounds, unionBounds, type Rect, type Stroke } from "./ink.ts";

export const NAME_LINE = 160;
export const NAME_LEFT = 80;
export const NAME_FONT = 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif';
/** What an empty line says. */
export const NAME_LABEL = "Chapter name";
/** Shorter writing is a slip of the pen (length of its path). */
const SLIP = 100;
/** Flat strokes underline a name. They are not writing. */
const FLAT = 30;

export function nameSize(name: string): number {
	return name.length > 45 ? 40 : 64;
}

export type Measure = (text: string, size: number) => number;

let context: CanvasRenderingContext2D | undefined;
const measureText: Measure = (text, size) => {
	context ??= document.createElement("canvas").getContext("2d")!;
	context.font = `${size}px ${NAME_FONT}`;
	return context.measureText(text).width;
};

/** Is this stroke on the name line? The pen's, with its middle in the strip. */
export function onNameLine(stroke: Stroke): boolean {
	const box = strokeBounds(stroke);
	return stroke.tool === "pen" && box.y0 + box.y1 < 2 * NAME_LINE;
}

/** The writing among these strokes that could be a name. */
export function nameInk(strokes: readonly Stroke[]): Stroke[] {
	const ink = strokes.filter(onNameLine);
	let path = 0;
	for (const { points } of ink) for (let i = 1; i < points.length; i++) path += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
	return path < SLIP ? [] : ink;
}

/** The printed name's place, or the label's on an empty line. */
export function nameBox(name: string, measure: Measure = measureText): Rect {
	const width = name ? measure(name, nameSize(name)) : measure(NAME_LABEL, 44);
	return { x0: NAME_LEFT, y0: 50, x1: Math.min(NAME_LEFT + width, PAGE_WIDTH - NAME_LEFT), y1: 118 };
}

/** Pages written before the name line existed keep what stands at their top. */
export function writtenAtTop(strokes: readonly Stroke[], name: string, measure?: Measure): boolean {
	const place = nameBox(name, measure);
	return strokes.some((s) => {
		const box = strokeBounds(s);
		return intersects(box, place) || (onNameLine(s) && box.y1 - box.y0 - 2 * s.width > FLAT);
	});
}

/** Writing on a printed name replaces the words under it. Beside them it adds to the name. */
export function splitName(name: string, ink: readonly Stroke[], measure: Measure = measureText): { before: string; under: string; after: string } {
	const parts = { before: [] as string[], under: [] as string[], after: [] as string[] };
	const written = unionBounds(ink);
	const box = nameBox(name, measure);
	const size = nameSize(name);
	const words = name.split(" ").filter(Boolean);
	words.forEach((word, i) => {
		const from = NAME_LEFT + measure(words.slice(0, i).map((w) => `${w} `).join(""), size);
		const to = from + measure(word, size);
		const covered = written && written.y0 < box.y1 && Math.min(to, written.x1) - Math.max(from, written.x0) > (to - from) / 2;
		parts[covered ? "under" : !written || from + to < written.x0 + written.x1 ? "before" : "after"].push(word);
	});
	return { before: parts.before.join(" "), under: parts.under.join(" "), after: parts.after.join(" ") };
}
