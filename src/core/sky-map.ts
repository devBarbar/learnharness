/**
 * How the constellations share the disc. As on a star atlas, every subject
 * owns one connected area. Its lessons are packed together first, then the
 * subjects around each other, and finally all of them grow until they jam
 * against the rim, which spreads them over the whole disc.
 */
export type Point = { x: number; y: number };
export type Circle = Point & { r: number };
/** A straight piece of border between two subjects, as x1, y1, x2, y2. */
export type SkyBorder = [number, number, number, number];
/** One lesson's room. Lessons of the same group share an area. */
export type Room = { r: number; group: string };

const reach = (circles: Circle[], { x, y }: Point) => Math.max(...circles.map(c => Math.hypot(c.x - x, c.y - y) + c.r));

/** Close to the smallest circle around the given ones. */
export function enclose(circles: Circle[]): Circle {
	const centre = { x: 0, y: 0 };
	for (let k = 0; k < 400; k++) {
		const far = circles.reduce((a, b) => reach([a], centre) >= reach([b], centre) ? a : b);
		centre.x += (far.x - centre.x) / (k + 2);
		centre.y += (far.y - centre.y) / (k + 2);
	}
	return { ...centre, r: reach(circles, centre) };
}

/** Place circles one by one, as close together as they get. Each touches an
 * earlier one, its neighbour `beside`. The result sits around the origin. */
function pack(radii: number[]): { circles: (Circle & { beside?: number })[]; r: number } {
	const placed: (Circle & { beside?: number })[] = [];
	let edge = 0;
	for (const r of radii) {
		let best: typeof placed[number] = { x: 0, y: 0, r }, least = Infinity;
		for (const [beside, p] of placed.entries()) for (let turn = 0.3; turn < Math.PI * 2 + 0.3; turn += Math.PI / 36) {
			const x = p.x + Math.cos(turn) * (p.r + r), y = p.y + Math.sin(turn) * (p.r + r), away = Math.hypot(x, y), cost = Math.max(edge, away + r) + away;
			if (cost >= least || placed.some(q => Math.hypot(q.x - x, q.y - y) < q.r + r - 0.01)) continue;
			least = cost;
			best = { x, y, r, beside };
		}
		placed.push(best);
		edge = Math.max(edge, Math.hypot(best.x, best.y) + r);
	}
	const rim = enclose(placed);
	return { circles: placed.map(c => ({ ...c, x: c.x - rim.x, y: c.y - rim.y })), r: rim.r };
}

/** The line two neighbours share: nearer to both of their circles than to any
 * other, inside the disc. Undefined when they aren't neighbours. */
function wall(circles: Circle[], a: number, b: number, radius: number): SkyBorder | undefined {
	const from = circles[a]!, to = circles[b]!, power = (c: Circle) => c.x ** 2 + c.y ** 2 - c.r ** 2;
	const nx = 2 * (to.x - from.x), ny = 2 * (to.y - from.y), square = nx * nx + ny * ny;
	if (!square) return;
	const along = (power(to) - power(from)) / square, x = nx * along, y = ny * along, dx = -ny / Math.sqrt(square), dy = nx / Math.sqrt(square);
	const room = radius ** 2 - x * x - y * y;
	if (room <= 0) return;
	let low = -Math.sqrt(room), high = -low;
	for (const [k, other] of circles.entries()) {
		if (k === a || k === b) continue;
		const ax = 2 * (other.x - from.x), ay = 2 * (other.y - from.y), left = power(other) - power(from) - ax * x - ay * y, slope = ax * dx + ay * dy;
		if (Math.abs(slope) < 1e-9) { if (left < 0) return; }
		else if (slope > 0) high = Math.min(high, left / slope);
		else low = Math.max(low, left / slope);
		if (high <= low) return;
	}
	return [x + dx * low, y + dy * low, x + dx * high, y + dy * high];
}

const pairs = (n: number) => Array.from({ length: n }, (_, a) => Array.from({ length: n - a - 1 }, (_, k) => [a, a + k + 1] as const)).flat();

/** Whether you can cross each subject without leaving it. A slit would read as
 * two areas. */
function connected(circles: Circle[], groups: string[], radius: number) {
	const home = circles.map((_, i) => i), root = (i: number): number => home[i] === i ? i : root(home[i]!);
	for (const [a, b] of pairs(circles.length)) {
		if (groups[a] !== groups[b] || root(a) === root(b)) continue;
		const door = wall(circles, a, b, radius);
		if (door && Math.hypot(door[2] - door[0], door[3] - door[1]) > Math.min(circles[a]!.r, circles[b]!.r) * 0.4) home[root(a)] = root(b);
	}
	return new Set(circles.map((_, i) => root(i))).size === new Set(groups).size;
}

/** Grow all circles evenly for as long as they fit. Lessons of one subject
 * stay `tied` to their neighbour, so nothing squeezes in between. */
function grow(start: Circle[], groups: string[], ties: [number, number][]): { radius: number; circles: Circle[] } {
	const rim = enclose(start), count = start.length;
	const tied = new Set(ties.map(([a, b]) => Math.min(a, b) * count + Math.max(a, b)));
	let circles = start.map(c => ({ ...c, x: c.x - rim.x, y: c.y - rim.y })), scale = 1;
	for (let next = 1.03; next < 2.5; next += 0.03) {
		const trial = circles.map((c, i) => ({ ...c, r: start[i]!.r * next }));
		let worst = 0;
		for (let round = 0; round < 160; round++) {
			worst = 0;
			for (let a = 0; a < count; a++) {
				const p = trial[a]!;
				for (let b = a + 1; b < count; b++) {
					const q = trial[b]!, dx = q.x - p.x, dy = q.y - p.y, touch = p.r + q.r, square = dx * dx + dy * dy;
					const loose = square > touch * touch;
					if (loose && !(square > (touch * 1.03) ** 2 && tied.has(a * count + b))) continue;
					const d = Math.sqrt(square) || 1, move = (loose ? touch * 1.03 : touch) - d;
					worst = Math.max(worst, Math.abs(move));
					p.x -= dx / d * move / 2; p.y -= dy / d * move / 2;
					q.x += dx / d * move / 2; q.y += dy / d * move / 2;
				}
				const d = Math.hypot(p.x, p.y), over = d + p.r - rim.r;
				if (over <= 0) continue;
				worst = Math.max(worst, over);
				if (d) { p.x -= p.x / d * Math.min(over, d); p.y -= p.y / d * Math.min(over, d); }
			}
			if (worst < 0.4) break;
		}
		if (worst >= 0.4 || !connected(trial, groups, rim.r)) break;
		circles = trial;
		scale = next;
	}
	return { radius: rim.r / scale, circles: circles.map((c, i) => ({ x: c.x / scale, y: c.y / scale, r: start[i]!.r })) };
}

export interface SkyMap { radius: number; spots: Point[]; borders: SkyBorder[] }

/** Subjects take their places in the order of `rooms`, oldest first, so a new
 * lesson hardly moves the others. */
export function arrange(rooms: Room[]): SkyMap {
	const groups = rooms.map(r => r.group), names = [...new Set(groups)];
	const parts = names.map(name => {
		const members = groups.flatMap((g, i) => g === name ? [i] : []);
		return { members, ...pack(members.map(i => rooms[i]!.r)) };
	});
	const homes = pack(parts.map(p => p.r)).circles;
	const ties = parts.length < 2 ? [] : parts.flatMap(({ members, circles }) => circles.flatMap(({ beside }, k): [number, number][] => beside === undefined ? [] : [[members[beside]!, members[k]!]]));
	// Turn the subjects in place and keep the turn that takes the least room.
	let seed = 7, best: ReturnType<typeof grow> | undefined;
	const chance = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	for (let attempt = 0; attempt < (rooms.length > 40 ? 4 : 10); attempt++) {
		const start: Circle[] = [];
		for (const [i, { members, circles }] of parts.entries()) {
			const turn = chance() * Math.PI * 2, cos = Math.cos(turn), sin = Math.sin(turn), home = homes[i]!;
			members.forEach((room, k) => {
				const { x, y, r } = circles[k]!;
				start[room] = { x: home.x + x * cos - y * sin, y: home.y + x * sin + y * cos, r };
			});
		}
		const grown = grow(start, groups, ties);
		if (!best || grown.radius < best.radius) best = grown;
	}
	const { radius, circles } = best!;
	return { radius, spots: circles.map(({ x, y }) => ({ x, y })),
		borders: pairs(rooms.length).flatMap(([a, b]) => {
			const border = groups[a] === groups[b] ? undefined : wall(circles, a, b, radius);
			return border ? [border] : [];
		}) };
}
