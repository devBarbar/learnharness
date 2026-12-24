import { planCallsLh } from "./contracts/plan.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import { isQuestionTool } from "./input-events.ts";
import { planReadiness, readinessSteps, type ReadinessLevel, type TopicReadiness } from "./plan-readiness.ts";
import type { Check } from "./retention.ts";
import { birthSessionOf } from "./session-clusters.ts";
import { byTopic, nextCheckpoint } from "./session-progress.ts";
import { sessionTarget } from "./session-target.ts";
import { arrange, enclose, type Point, type Room, type SkyBorder, type SkyMap } from "./sky-map.ts";
import { reviewDate, reviewDay } from "./spaced-reasoning.ts";

/**
 * The Progress planisphere, shared by desktop and iOS. Each lesson is a
 * constellation: plan topics are its main stars, plan edges its lines, and
 * recorded ideas gather around the topic being taught at the time. Lessons on
 * one subject share an area with borders, as on a star atlas. The rim is a
 * calendar. Every mark is one saved topic, idea, chain or answer. Nothing here
 * estimates mastery, and positions carry no meaning beyond grouping.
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
	/** Its room. A point belongs to the lesson with the least distance² − r². */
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
/** An outermost folder, or a lesson outside the folders. */
export interface SkySubject {
	/** The folder's id or the lesson's. */
	id: string;
	name: string;
	/** The circle around its lessons. */
	x: number;
	y: number;
	r: number;
	lessons: number[];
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
	subjects: SkySubject[];
	borders: SkyBorder[];
	ideas: SkyIdea[];
	links: [number, number][];
}

export interface SkySource {
	id: string;
	kind: SkyLesson["kind"];
	title: string;
	created: number;
	subject?: { id: string; name: string };
	target?: string;
	next?: string;
	weakest?: string;
	topics: (TopicReadiness & { started?: number; history: { at: number; level: ReadinessLevel }[] })[];
	edges: { from: string; to: string }[];
	/** Idea id → topic id. */
	about: Map<string, string>;
}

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

/** Plans and maps take a moment to settle, and only their key decides how. */
function remember<T>(known: Map<string, T>, key: string, make: () => T): T {
	let value = known.get(key);
	if (!value) {
		if (known.size > 300) known.clear();
		known.set(key, value = make());
	}
	return value;
}
const plans = new Map<string, Point[]>(), maps = new Map<string, SkyMap>();
function layout(source: SkySource) {
	const ids = source.topics.map(t => t.id), edges = source.edges.map(({ from, to }) => ({ from, to }));
	return remember(plans, JSON.stringify([source.id, ids, edges]), () => constellation(ids, edges, source.id));
}
const settle = (rooms: Room[]) => remember(maps, JSON.stringify(rooms), () => arrange(rooms));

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
		// In steps, so a few more ideas don't redraw the map.
		return { stars, ideas, r: Math.ceil(Math.max(22, ...stars.map(p => Math.hypot(p.x, p.y) + 13), ...ideas.map(p => Math.hypot(p.x, p.y) + 5)) / 8) * 8 };
	});
	const homes = shown.map(s => s.subject ?? { id: s.id, name: s.title });
	const { radius, spots, borders } = settle(homes.map(({ id }, i) => ({ r: local[i]!.r, group: id })));
	const subjects = [...groupBy(homes.map((_, i) => i), i => homes[i]!.id).values()].map((lessons): SkySubject => {
		const { x, y, r } = enclose(lessons.map(i => ({ ...spots[i]!, r: local[i]!.r })));
		return { ...homes[lessons[0]!]!, x: round(x), y: round(y), r: round(r), lessons };
	});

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
		return { id: source.id, kind: source.kind, title: source.title, x: round(spots[lesson]!.x), y: round(spots[lesson]!.y), r: local[lesson]!.r,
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
	return { radius: round(radius), start: time.start, unit: time.unit, today: time.today, size: time.size, slots, marks, lessons, subjects,
		borders: borders.map(line => line.map(n => round(n)) as SkyBorder), ideas, links: [...links.values()] };
}
