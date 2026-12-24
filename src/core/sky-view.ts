import type { ReadinessLevel } from "./plan-readiness.ts";
import type { Sky, SkyLesson, SkyTopic } from "./sky.ts";

/** Reading a sky at one date. The dial runs clockwise from just past twelve
 * o'clock and leaves a gap where the first and last day would touch. */
const gap = 0.03;
const turn = Math.PI * 2;

/** The dial position after everything saved so far. */
export const skyEnd = (sky: Sky) => sky.today + 1;

/** Undefined until the topic starts. */
export function levelAt(topic: Pick<SkyTopic, "steps">, at: number): ReadinessLevel | undefined {
	return topic.steps.findLast(s => s.at <= at)?.level;
}

export function dialAngle(sky: Pick<Sky, "size">, at: number) {
	return (gap / 2 + at / sky.size * (1 - gap)) * turn - turn / 4;
}

/** The saved moment under a pointer. The days ahead rest on today. */
export function dialPosition(sky: Pick<Sky, "size" | "today">, x: number, y: number) {
	const share = ((Math.atan2(y, x) + turn / 4 + turn) % turn) / turn;
	if (share < gap / 2) return 0;
	return Math.min(sky.today + 1, (share - gap / 2) / (1 - gap) * sky.size);
}

/** Where the dial stands after a share of the replay. Days with saved work
 * take longer than empty ones. */
export function replayAt(sky: Pick<Sky, "slots" | "today">, share: number) {
	const weights = Array.from({ length: sky.today + 1 }, (_, i) => {
		const [ideas, answers] = sky.slots[i] ?? [0, 0];
		return ideas + answers ? 1 + Math.sqrt(ideas + answers) / 2 : 0.7;
	});
	let left = Math.max(0, share) * weights.reduce((sum, w) => sum + w, 0);
	for (const [slot, weight] of weights.entries()) {
		if (left < weight) return slot + left / weight;
		left -= weight;
	}
	return sky.today + 1;
}

/** Noon on the slot's first day, so the calendar date survives any offset. */
export function slotDate(sky: Pick<Sky, "start" | "unit">, slot: number) {
	const date = new Date(sky.start + "T12:00:00");
	date.setDate(date.getDate() + slot * sky.unit);
	return date;
}

/** Counts for some lessons, or for all of them. Mock exams are not study
 * topics, as in the session plan. */
export function skyCounts(sky: Sky, at: number, lessons?: readonly number[]) {
	const topics = (lessons?.map(i => sky.lessons[i]!) ?? sky.lessons).flatMap(l => l.topics.filter(t => !t.mock));
	return {
		ideas: sky.ideas.filter(i => i.at <= at && (!lessons || lessons.includes(i.lesson))).length,
		started: topics.filter(t => levelAt(t, at)).length, topics: topics.length,
	};
}

/** The lesson in whose room a point of the disc lies. */
export function lessonAt(sky: Pick<Sky, "lessons">, x: number, y: number) {
	const away = (l: SkyLesson) => (l.x - x) ** 2 + (l.y - y) ** 2 - l.r ** 2;
	return sky.lessons.reduce((best, l, i) => away(l) < away(sky.lessons[best]!) ? i : best, 0);
}

/** Calendar days from the host's today to a target date. */
export function daysUntil(sky: Pick<Sky, "start" | "unit">, date: string, today: Date) {
	const target = new Date(date + "T12:00:00"), from = new Date(today);
	from.setHours(12, 0, 0, 0);
	return Math.round((target.getTime() - from.getTime()) / 86_400_000);
}
