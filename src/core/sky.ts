import { planCallsLh } from "./contracts/plan.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import { isQuestionTool } from "./input-events.ts";
import { planReadiness, readinessSteps, type ReadinessLevel, type TopicReadiness } from "./plan-readiness.ts";
import type { Check } from "./retention.ts";
import { birthSessionOf } from "./session-clusters.ts";
import { byTopic, nextCheckpoint } from "./session-progress.ts";
import { sessionTarget } from "./session-target.ts";
import { reviewDate, reviewDay } from "./spaced-reasoning.ts";

/**
 * The Progress planisphere, shared by desktop and iOS. Each lesson is a
 * constellation: plan topics are its main stars, plan edges its lines, and
 * recorded ideas gather around the topic being taught at the time. The rim is
 * a calendar. Every mark is one saved topic, idea, chain or answer. Nothing
 * here estimates mastery, and positions carry no meaning beyond grouping.
 */
export interface SkyTopic extends TopicReadiness {
	x: number;
	y: number;
	/** Dial positions where the mark changed. Empty until the topic starts. */
	steps: { at: number; level: ReadinessLevel }[];
}
export interface SkyLesson {
	/** A session id, an imported source id, or "other". */
	id: string;
	kind: "lesson" | "practice" | "notes" | "other";
	title: string;
	x: number;
	y: number;
	r: number;
	/** Dial position where the plan appears. */
	at: number;
	target?: string;
	/** Topic ids for the next check and the weakest topic. */
	next?: string;
	weakest?: string;
	topics: SkyTopic[];
	/** Prerequisite → dependent, as topic indexes. */
	edges: [number, number][];
	/** This lesson's share of the dial, as [slot, count]. */
	work: [number, number][];
}
export interface SkyIdea {
	id: string;
	lesson: number;
	topic?: number;
	x: number;
	y: number;
	at: number;
	/** Reasoning chains it takes part in. */
	size: number;
}
export interface Sky {
	radius: number;
	/** Host calendar date of slot 0. A slot covers `unit` days. */
	start: string;
	unit: number;
	today: number;
	/** Number of slots, including the days left until the last target. */
	size: number;
	/** [ideas, answers] per slot up to today. */
	slots: [number, number][];
	marks: { slot: number; date: string; lessons: string[] }[];
	lessons: SkyLesson[];
	ideas: SkyIdea[];
	links: [number, number][];
}

export interface SkySource {
	id: string;
	kind: SkyLesson["kind"];
	title: string;
	created: number;
	/** Sessions in the same folder settle next to each other. */
	group?: string;
	target?: string;
	next?: string;
	weakest?: string;
	topics: (TopicReadiness & { started?: number; history: { at: number; level: ReadinessLevel }[] })[];
	edges: { from: string; to: string }[];
	/** Idea id → topic id. */
	about: Map<string, string>;
}

type Point = { x: number; y: number };
type Circle = Point & { r: number };

const day = 86_400_000;
const spacing = 20;
const golden = Math.PI * (3 - Math.sqrt(5));

/** A passage prepares the question that comes before the learner's next turn.
 * Otherwise it continues the topic of the last question. Material before the
 * first question has no topic. */
function taughtTopic(messages: ChatRecord["messages"], calls: ReturnType<typeof planCallsLh>, index: number) {
	const next = calls.find(c => c.index >= index);
	const interrupted = next && messages.slice(index, next.index).some(m => m.role === "user" || (m.role === "toolResult" && isQuestionTool(m.toolName)));
	return (interrupted === false ? next : calls.findLast(c => c.index < index))?.nodeId;
}

export function skySource(chat: ChatRecord, checks: Check[], ideas: GraphNode[], now: number): SkySource {
	const lesson = chat.kind !== "practice" && !chat.course && !!chat.tree?.nodes.length;
	const base = { id: chat.id, kind: chat.kind === "practice" ? "practice" : "lesson", title: chat.title.trim(),
		created: Date.parse(chat.createdAt), topics: [], edges: [], about: new Map() } satisfies SkySource;
	if (!lesson) return base;
	const calls = planCallsLh(chat.tree!, chat.messages);
	const index = new Map(chat.messages.map((m, i) => [(m as { id?: string }).id, i]));
	const about = new Map<string, string>();
	for (const idea of ideas) {
		const at = index.get(idea.provenance[0]?.messageId);
		const topic = at === undefined ? undefined : taughtTopic(chat.messages, calls, at);
		if (topic) about.set(idea.id, topic);
	}
	const { topics, weakest, pending } = planReadiness(chat, checks, now);
	const history = byTopic(checks);
	return { ...base, about, weakest, next: pending ? undefined : nextCheckpoint(chat, checks, now)?.nodeId, target: sessionTarget(chat), edges: chat.tree!.edges,
		topics: topics.map(t => ({ ...t, history: readinessSteps(history.get(t.id) ?? []),
			started: (chat.messages[calls.find(c => c.nodeId === t.id)?.index ?? -1] as { timestamp?: number } | undefined)?.timestamp })) };
}

function groupBy<T, K>(items: T[], key: (item: T) => K) {
	const groups = new Map<K, T[]>();
	for (const item of items) {
		const k = key(item), list = groups.get(k);
		if (list) list.push(item);
		else groups.set(k, [item]);
	}
	return groups;
}

function hash(text: string) {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return (h >>> 0) / 4294967296;
}

const reach = (circles: Circle[], { x, y }: Point) => Math.max(...circles.map(c => Math.hypot(c.x - x, c.y - y) + c.r));

/** Close to the smallest circle around the given ones. */
function enclose(circles: Circle[]): Circle {
	const centre = { x: 0, y: 0 };
	for (let k = 0; k < 400; k++) {
		const far = circles.reduce((a, b) => reach([a], centre) >= reach([b], centre) ? a : b);
		centre.x += (far.x - centre.x) / (k + 2);
		centre.y += (far.y - centre.y) / (k + 2);
	}
	return { ...centre, r: reach(circles, centre) };
}

/** Prerequisites run along one seeded axis, then a short force pass spaces
 * the stars. It reads only the plan, so new evidence never moves a star. */
export function constellation(ids: string[], edges: { from: string; to: string }[], seed: string): Point[] {
	if (!ids.length) return [];
	const index = new Map(ids.map((id, i) => [id, i]));
	const links = edges.flatMap(e => {
		const a = index.get(e.from), b = index.get(e.to);
		return a === undefined || b === undefined ? [] : [[a, b] as const];
	});
	const depth = ids.map(() => 0);
	for (let pass = 0; pass < ids.length; pass++) for (const [a, b] of links) depth[b] = Math.min(ids.length, Math.max(depth[b]!, depth[a]! + 1));
	const deepest = Math.max(1, ...depth), half = spacing * Math.sqrt(ids.length) * 0.62, turn = hash(seed) * Math.PI * 2;
	const points = ids.map((id, i) => {
		const along = (depth[i]! / deepest - 0.5) * 2 * half, side = (hash(id + seed) - 0.5) * 1.8 * half;
		return { x: Math.cos(turn) * along - Math.sin(turn) * side, y: Math.sin(turn) * along + Math.cos(turn) * side };
	});
	const rounds = 420;
	for (let step = 0; step < rounds; step++) {
		const force = points.map(p => ({ x: p.x * -0.012, y: p.y * -0.012 }));
		const push = (a: number, b: number, strength: (d: number) => number) => {
			const dx = points[b]!.x - points[a]!.x, dy = points[b]!.y - points[a]!.y, d = Math.max(1, Math.hypot(dx, dy)), f = strength(d) / d;
			force[a]!.x += dx * f; force[a]!.y += dy * f;
			force[b]!.x -= dx * f; force[b]!.y -= dy * f;
		};
		for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++)
			push(a, b, d => -260 / (d * d) - Math.max(0, spacing - d) * 0.25);
		for (const [a, b] of links) push(a, b, d => (d - spacing * 1.05) * 0.035);
		points.forEach((p, i) => {
			const f = Math.hypot(force[i]!.x, force[i]!.y) || 1, cap = Math.min(f, 6 * (1 - step / rounds) + 0.2) / f;
			p.x += force[i]!.x * cap;
			p.y += force[i]!.y * cap;
		});
	}
	const centre = enclose(points.map(p => ({ ...p, r: 0 })));
	return points.map(p => ({ x: p.x - centre.x, y: p.y - centre.y }));
}

/** Place circles one by one, near their folder and the middle. */
function pack(items: { r: number; group: string }[]): Circle[] {
	const placed: (Circle & { group: string })[] = [];
	for (const item of items) {
		if (!placed.length) { placed.push({ x: 0, y: 0, ...item }); continue; }
		const kin = placed.filter(p => p.group === item.group);
		const middle = kin.length && { x: kin.reduce((s, p) => s + p.x, 0) / kin.length, y: kin.reduce((s, p) => s + p.y, 0) / kin.length };
		let best: Point = { x: 0, y: 0 }, least = Infinity;
		for (const p of placed) for (let turn = 0.3; turn < Math.PI * 2 + 0.3; turn += Math.PI / 36) {
			const spot = { x: p.x + Math.cos(turn) * (p.r + item.r), y: p.y + Math.sin(turn) * (p.r + item.r) };
			if (placed.some(q => Math.hypot(q.x - spot.x, q.y - spot.y) < q.r + item.r - 0.01)) continue;
			const cost = Math.hypot(spot.x, spot.y) + reach([...placed, { ...spot, r: item.r }], { x: 0, y: 0 }) * 0.8 +
				(middle ? Math.hypot(spot.x - middle.x, spot.y - middle.y) * 0.55 : 0);
			if (cost < least) { least = cost; best = spot; }
		}
		placed.push({ ...best, ...item });
	}
	return placed;
}

/** Grow the packed circles until they jam against the rim, then shrink the
 * sky by the same factor. This spreads lessons over the whole disc. */
export function arrange(items: { r: number; group: string }[]): { radius: number; spots: Point[] } {
	const packed = pack(items), rim = enclose(packed);
	let spots: Point[] = packed.map(c => ({ x: c.x - rim.x, y: c.y - rim.y })), scale = 1;
	for (let next = 1.02; next < 2; next += 0.02) {
		const trial = spots.map(p => ({ ...p }));
		let worst = 0;
		for (let round = 0; round < 160; round++) {
			worst = 0;
			for (let a = 0; a < trial.length; a++) {
				const p = trial[a]!, r = items[a]!.r * next;
				for (let b = a + 1; b < trial.length; b++) {
					const q = trial[b]!, dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1, over = r + items[b]!.r * next - d;
					if (over <= 0) continue;
					worst = Math.max(worst, over);
					p.x -= dx / d * over / 2; p.y -= dy / d * over / 2;
					q.x += dx / d * over / 2; q.y += dy / d * over / 2;
				}
				const d = Math.hypot(p.x, p.y), over = d + r - rim.r;
				if (over <= 0 || !d) { if (over > 0) worst = Math.max(worst, over); continue; }
				worst = Math.max(worst, over);
				p.x -= p.x / d * Math.min(over, d); p.y -= p.y / d * Math.min(over, d);
			}
			if (worst < 0.4) break;
		}
		if (worst >= 0.4) break;
		spots = trial;
		scale = next;
	}
	return { radius: rim.r / scale, spots: spots.map(p => ({ x: p.x / scale, y: p.y / scale })) };
}

const layouts = new Map<string, Point[]>();
function layout(source: SkySource) {
	const ids = source.topics.map(t => t.id), key = JSON.stringify([source.id, ids, source.edges.map(e => [e.from, e.to])]);
	let points = layouts.get(key);
	if (!points) {
		if (layouts.size > 300) layouts.clear();
		layouts.set(key, points = constellation(ids, source.edges, source.id));
	}
	return points;
}

/** Ideas without a topic float in the emptiest part of their constellation. */
function clearing(stars: Point[]): Point {
	if (!stars.length) return { x: 0, y: 0 };
	const edge = Math.max(...stars.map(p => Math.hypot(p.x, p.y)));
	let best = { x: 0, y: 0 }, most = -Infinity;
	for (let ring = 0; ring <= 6; ring++) for (let turn = 0; turn < (ring ? 24 : 1); turn++) {
		const r = (edge + spacing) * ring / 6, a = turn * Math.PI / 12, spot = { x: Math.cos(a) * r, y: Math.sin(a) * r };
		const room = Math.min(spacing, ...stars.map(p => Math.hypot(p.x - spot.x, p.y - spot.y))) - r * 0.12;
		if (room > most) { most = room; best = spot; }
	}
	return best;
}

function swarm(count: number, star: boolean): Point[] {
	const inner = star ? 4.6 : 0, outer = 11.5 * (star ? Math.min(1.5, Math.max(1, count / 14) ** 0.35) : Math.max(1, Math.sqrt(count / 14)));
	return Array.from({ length: count }, (_, i) => {
		const r = inner + (outer - inner) * Math.sqrt((i + 0.5) / Math.max(count, 14));
		return { x: Math.cos(i * golden) * r, y: Math.sin(i * golden) * r };
	});
}

const round = (n: number, places = 1) => +n.toFixed(places);

/** Calendar slots. Long histories switch from days to weeks, then to four
 * weeks, so each mark stays readable. */
function calendar(first: number, now: number, targets: string[]) {
	const start = reviewDay(first), days = (time: number) => Math.round((reviewDay(time) - start) / day);
	const past = days(now) + 1;
	const ahead = Math.max(0, ...targets.map(t => days(new Date(t + "T12:00:00").getTime()) + 1 - past).filter(n => n <= Math.max(28, past)));
	const total = Math.max(14, past + ahead), unit = [1, 7].find(n => total / n <= 180) ?? 28;
	const slot = (time: number) => Math.floor(days(time) / unit);
	const today = slot(now);
	return { start: reviewDate(start), unit, today, size: Math.ceil(total / unit), slot, past: (time: number) => Math.min(today, Math.max(0, slot(time))),
		at: (time: number) => {
			const s = Math.min(today, Math.max(0, slot(time))), from = reviewDay(start, s * unit), to = reviewDay(start, (s + 1) * unit);
			return s + Math.min(0.999, Math.max(0, (time - from) / (to - from)));
		} };
}

export function buildSky(graph: { nodes: GraphNode[]; chains: GraphChain[] }, sources: SkySource[],
	answers: { chatId: string; at: number; concepts: string[] }[], now: number): Sky | undefined {
	const known = new Set(sources.map(s => s.id));
	const born = new Map<string, GraphNode[]>();
	for (const node of graph.nodes) {
		const birth = birthSessionOf(node), id = birth && known.has(birth) ? birth : "other";
		if (!born.has(id)) born.set(id, []);
		born.get(id)!.push(node);
	}
	const made = (node: GraphNode) => Date.parse(node.createdAt) || now;
	for (const list of born.values()) list.sort((a, b) => made(a) - made(b) || (a.id < b.id ? -1 : 1));
	const others = born.get("other");
	const shown = [...sources, ...(others ? [{ id: "other", kind: "other" as const, title: "Other ideas", created: made(others[0]!), topics: [], edges: [], about: new Map<string, string>() }] : [])]
		.filter(s => s.topics.length || born.has(s.id))
		.sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
	if (!shown.length) return;

	const time = calendar(Math.min(now, ...shown.map(s => s.created), ...graph.nodes.map(made), ...answers.map(a => a.at)), now,
		shown.flatMap(s => s.target ?? []));
	const slots = Array.from({ length: time.today + 1 }, (): [number, number] => [0, 0]);
	const work = shown.map(() => new Map<number, number>());
	const count = (lesson: number | undefined, at: number, kind: 0 | 1) => {
		const slot = time.past(at);
		slots[slot]![kind]++;
		if (lesson !== undefined) work[lesson]!.set(slot, (work[lesson]!.get(slot) ?? 0) + 1);
	};

	const chains = new Map<string, number>();
	for (const c of graph.chains) for (const id of new Set([...c.premises, c.conclusion])) chains.set(id, (chains.get(id) ?? 0) + 1);

	// Lay out each lesson around its own centre before placing the lessons.
	const local = shown.map(source => {
		const stars = layout(source), topics = new Map(source.topics.map((t, i) => [t.id, i]));
		const groups = groupBy(born.get(source.id) ?? [], node => topics.get(source.about.get(node.id) ?? "") ?? -1);
		const ideas = [...groups].flatMap(([topic, nodes]) => {
			const centre = topic < 0 ? clearing(stars) : stars[topic]!, offsets = swarm(nodes.length, topic >= 0), turn = hash(source.id + topic) * Math.PI * 2;
			return nodes.map((node, i) => ({ node, topic, x: centre.x + offsets[i]!.x * Math.cos(turn) - offsets[i]!.y * Math.sin(turn),
				y: centre.y + offsets[i]!.x * Math.sin(turn) + offsets[i]!.y * Math.cos(turn) }));
		});
		return { stars, ideas, r: Math.max(22, ...stars.map(p => Math.hypot(p.x, p.y) + 13), ...ideas.map(p => Math.hypot(p.x, p.y) + 5)) };
	});
	const { radius, spots } = arrange(shown.map((s, i) => ({ r: local[i]!.r, group: s.group ?? s.id })));

	const placed = local.flatMap((l, lesson) => l.ideas.map(idea => ({ ...idea, lesson })))
		.sort((a, b) => made(a.node) - made(b.node) || (a.node.id < b.node.id ? -1 : 1));
	for (const { node, lesson } of placed) count(lesson, made(node), 0);
	const position = new Map(placed.map((p, i) => [p.node.id, i]));
	const lessonOf = new Map(shown.map((s, i) => [s.id, i]));
	for (const a of answers) {
		// Practice belongs to the lesson that taught the idea it tested.
		const idea = a.concepts.map(id => position.get(id)).find(i => i !== undefined);
		count(lessonOf.get(a.chatId) ?? (idea === undefined ? undefined : placed[idea]!.lesson), a.at, 1);
	}
	// Ideas arrive in batches. Spread each day's evenly so a replay is smooth.
	const seen = new Map<number, number>();
	const ideas: SkyIdea[] = placed.map(({ node, topic, lesson, x, y }) => {
		const slot = time.past(made(node)), order = seen.get(slot) ?? 0;
		seen.set(slot, order + 1);
		return { id: node.id, lesson, ...(topic >= 0 && { topic }), x: round(spots[lesson]!.x + x), y: round(spots[lesson]!.y + y),
			at: round(slot + (order + 0.5) / slots[slot]![0], 3), size: chains.get(node.id) ?? 0 };
	});
	const firstIdea = new Map<string, number>();
	for (const i of ideas) if (i.topic !== undefined && !firstIdea.has(i.lesson + "/" + i.topic)) firstIdea.set(i.lesson + "/" + i.topic, i.at);

	const lessons = shown.map((source, lesson): SkyLesson => {
		const topics = source.topics.map(({ started, history, ...topic }, i): SkyTopic => {
			const steps = history.map(h => ({ at: round(time.at(h.at), 3), level: h.level }));
			const start = Math.min(started === undefined ? Infinity : round(time.at(started), 3), firstIdea.get(lesson + "/" + i) ?? Infinity);
			if (start < (steps[0]?.at ?? Infinity)) steps.unshift({ at: start, level: "unscored" });
			return { ...topic, x: round(spots[lesson]!.x + local[lesson]!.stars[i]!.x), y: round(spots[lesson]!.y + local[lesson]!.stars[i]!.y),
				steps: steps.filter((s, k) => s.level !== steps[k - 1]?.level) };
		});
		const index = new Map(topics.map((t, i) => [t.id, i]));
		return { id: source.id, kind: source.kind, title: source.title, x: round(spots[lesson]!.x), y: round(spots[lesson]!.y), r: round(local[lesson]!.r),
			at: Math.min(round(time.at(source.created), 3), ...topics.flatMap(t => t.steps[0]?.at ?? []), ...ideas.filter(i => i.lesson === lesson).slice(0, 1).map(i => i.at)),
			target: source.target, next: source.next, weakest: source.weakest, topics,
			edges: source.edges.flatMap(e => {
				const from = index.get(e.from), to = index.get(e.to);
				return from === undefined || to === undefined ? [] : [[from, to] as [number, number]];
			}),
			work: [...work[lesson]!].sort(([a], [b]) => a - b) };
	});

	const links = new Map<string, [number, number]>();
	for (const c of graph.chains) for (const id of c.premises) {
		const a = position.get(id), b = position.get(c.conclusion);
		if (a !== undefined && b !== undefined && a !== b) links.set(Math.min(a, b) + "/" + Math.max(a, b), [a, b]);
	}
	const dates = groupBy(shown.filter(s => s.target), s => s.target!);
	const marks = [...dates].map(([date, list]) => ({ slot: time.slot(new Date(date + "T12:00:00").getTime()), date, lessons: list.map(s => s.id) }))
		.filter(m => m.slot >= 0 && m.slot < time.size).sort((a, b) => a.slot - b.slot);
	return { radius: round(radius), start: time.start, unit: time.unit, today: time.today, size: time.size, slots, marks, lessons, ideas, links: [...links.values()] };
}
