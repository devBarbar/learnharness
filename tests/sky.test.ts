/** The Progress sky, from entirely synthetic lessons. */
process.env.TZ = "Europe/Helsinki";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import { derivePlanStatusesLh, planCallsLh } from "../src/core/contracts/plan.ts";
import { newUserMessage } from "../src/core/native-messages.ts";
import { readinessSteps } from "../src/core/plan-readiness.ts";
import type { Check } from "../src/core/retention.ts";
import { buildSky, constellation, skySource, type Sky, type SkyLesson, type SkySource } from "../src/core/sky.ts";
import { arrange } from "../src/core/sky-map.ts";
import { daysUntil, dialAngle, dialPosition, lessonAt, levelAt, replayAt, skyCounts, skyEnd, slotDate } from "../src/core/sky-view.ts";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";

// Clocks change on 29 March, inside the first weeks of these lessons.
const at = (day: number, hour = 12, minute = 0) => new Date(2026, 2, 2 + day, hour, minute).getTime();
const now = at(40, 18);
const tree = { version: 1, nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }, { id: "c", title: "Distance" }, { id: "m", title: "Mock exam" }],
	edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "m" }] };

const pose = (id: string, nodeId: string, time: number, args: object = { type: "check" }, name = "quiz") =>
	({ ...fauxAssistantMessage([fauxToolCall(name, { nodeId, question: "Which one?", ...args }, { id: "call_" + id })], { stopReason: "toolUse" }), id, timestamp: time });
const prose = (id: string, time: number) => ({ ...fauxAssistantMessage([fauxText("Explanation")]), id, timestamp: time });
const said = (id: string, time: number) => ({ ...newUserMessage("Go on"), id, timestamp: time });
const answered = (id: string, time: number) =>
	({ id: "answer_" + id, role: "toolResult" as const, toolCallId: "call_" + id, toolName: "quiz", content: [], details: {}, isError: false, timestamp: time });
const lesson = (id: string, day: number, messages: ChatRecord["messages"] = [], extra: Partial<ChatRecord> = {}): ChatRecord =>
	({ ...cuedCheck, sideChats: undefined, id, title: "Lesson " + id, createdAt: new Date(at(day)).toISOString(), messages, tree, ...extra });
const idea = (id: string, chatId: string, messageId: string, time: number): GraphNode =>
	({ id, name: "Idea " + id, statement: "Statement " + id, aliases: [], createdAt: new Date(time).toISOString(), provenance: chatId ? [{ chatId, messageId }] : [] });
const chain = (id: string, premises: string[], conclusion: string): GraphChain =>
	({ id, premises, conclusion, createdAt: new Date(now).toISOString(), provenance: [] });

const first: Check = { chatId: "one", nodeId: "a", title: "Rates", answerId: "first", posed: at(3, 9), at: at(3, 10), checkpoint: "start", scorePercent: 45, grade: "partial" };
const practice: Check = { ...first, checkpoint: undefined, posed: at(4, 9), at: at(4, 10), answerId: "practice" };
const apply: Check = { ...first, checkpoint: "apply", posed: at(5, 9), at: at(5, 10), answerId: "apply", grade: "independent", scorePercent: 100 };
const later: Check = { ...apply, checkpoint: "followup", posed: at(8, 9), at: at(8, 10), answerId: "later" };
const slump: Check = { ...practice, posed: at(20, 9), at: at(20, 10), answerId: "slump" };

const one = lesson("one", 0, [prose("intro", at(0)), said("begin", at(0)), pose("q1", "a", at(2)), answered("q1", at(2)), prose("feedback", at(2, 13)), said("why", at(2, 14)),
	prose("before", at(6)), pose("q2", "b", at(6, 13)), answered("q2", at(6, 13)), prose("bridge", at(9)), pose("guess", "c", at(9), { type: "predict" }),
	answered("guess", at(9)), prose("reveal", at(9, 13))]);
const ideas = [idea("n_feedback", "one", "feedback", at(2, 14)), idea("n_before", "one", "before", at(6, 14)), idea("n_bridge", "one", "bridge", at(9, 14)),
	idea("n_guess", "one", "guess", at(9, 14)), idea("n_reveal", "one", "reveal", at(9, 14)), idea("n_intro", "one", "intro", at(0, 14)),
	idea("n_lost", "one", "deleted-message", at(9, 15))];
const plain = (id: string, day: number, extra: Partial<SkySource> = {}): SkySource =>
	({ id, kind: "lesson", title: "Lesson " + id, created: at(day), topics: [], edges: [], about: new Map(), ...extra });

test("an idea joins the question it prepares, or else the topic of the last one", () => {
	const { about, kind, topics, edges } = skySource(one, [], ideas, now);
	assert.equal(about.get("n_feedback"), "a", "the learner spoke before the next question");
	assert.equal(about.get("n_before"), "b");
	assert.equal(about.get("n_bridge"), "c", "a passage also prepares a prediction");
	assert.equal(about.get("n_guess"), "c");
	assert.equal(about.get("n_reveal"), "c", "nothing follows the last question");
	assert.equal(about.has("n_intro"), false, "an overview belongs to no topic");
	assert.equal(about.has("n_lost"), false);
	assert.equal(kind, "lesson");
	assert.deepEqual(edges, tree.edges);
	assert.deepEqual(topics.map(t => t.started), [at(2), at(6, 13), at(9), undefined]);
});

test("scheduled reviews never move the learner, and calls keep their place in the record", () => {
	const messages = [pose("q1", "a", at(1)), pose("r1", "b", at(2), { review: "why" }, "explain"), pose("r2", "c", at(3), { checkpoint: "followup" }, "explain"),
		pose("e1", "b", at(4), { type: "check" }, "explain"), pose("x", "unknown", at(5)), pose("p", "a", at(6), {}, "problem")];
	assert.deepEqual(planCallsLh(tree, messages), [{ nodeId: "a", index: 0 }, { nodeId: "b", index: 3 }]);
	const { current, visited } = derivePlanStatusesLh(tree, messages);
	assert.equal(current, "b");
	assert.deepEqual([...visited], ["a"]);
});

test("practice, courses and unplanned chats have no stars of their own", () => {
	for (const chat of [{ ...one, kind: "practice" as const }, { ...one, tree: undefined }, { ...one, tree: { ...tree, nodes: [] } }]) {
		const source = skySource(chat, [], ideas, now);
		assert.deepEqual([source.topics, source.edges, source.about.size], [[], [], 0]);
		assert.equal(source.kind, chat.kind === "practice" ? "practice" : "lesson");
	}
});

test("a mark changes only with results saved by then", () => {
	const history = [first, practice, apply, later, slump];
	assert.deepEqual(readinessSteps(history), [{ at: first.at, level: "weak" }, { at: apply.at, level: "recheck" },
		{ at: later.at, level: "confirmed" }, { at: slump.at, level: "weak" }]);
	assert.deepEqual(readinessSteps([practice]), [{ at: practice.at, level: "unscored" }]);
	assert.deepEqual(readinessSteps([]), []);
	const sky = buildSky({ nodes: [], chains: [] }, [skySource(one, history, [], now)], [], now)!, [topic, , third, mock] = sky.lessons[0]!.topics;
	const level = (day: number) => levelAt(topic!, day);
	assert.deepEqual([level(1), level(2.99), level(3.99), level(5.99), level(8.99), level(19.99), level(Infinity)],
		[undefined, "unscored", "weak", "recheck", "confirmed", "confirmed", "weak"]);
	assert.equal(levelAt(third!, Infinity), "unscored");
	assert.equal(levelAt(mock!, Infinity), undefined);
	assert.deepEqual([mock!.mock, sky.lessons[0]!.weakest], [true, "a"]);
	assert.deepEqual(sky.lessons[0]!.edges, [[0, 1], [1, 2], [2, 3]]);
});

const nearest = (points: { x: number; y: number }[]) => Math.min(...points.flatMap((p, i) => points.slice(i + 1).map(q => Math.hypot(p.x - q.x, p.y - q.y))));

test("every plan gets separate stars, the same ones every time", () => {
	const ids = (n: number) => Array.from({ length: n }, (_, i) => "t" + i);
	for (const n of [1, 2, 3, 9, 30, 70]) {
		const list = ids(n), row = list.slice(1).map((to, i) => ({ from: list[i]!, to })), fan = list.slice(1).map(to => ({ from: "t0", to }));
		for (const edges of [[], row, fan, [...row, { from: list.at(-1)!, to: "t0" }, { from: "gone", to: "t0" }, { from: "t0", to: "t0" }]]) {
			const stars = constellation(list, edges, "seed");
			assert.equal(stars.length, n);
			assert.ok(stars.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
			if (n > 1) assert.ok(nearest(stars) > 9, `${n} stars stay apart: ${nearest(stars)}`);
			assert.deepEqual(constellation(list, edges, "seed"), stars);
		}
	}
	assert.notDeepEqual(constellation(ids(9), [], "one"), constellation(ids(9), [], "two"));
	assert.deepEqual(constellation([], [], "seed"), []);
});

/** Lessons of many sizes, dealt to subjects of one to five. */
const libraries = [[[30]], [[22], [22]], [[90, 22, 22], [22]], [[24, 40, 32, 24, 64]], [[140, 30], [60, 24, 24], [80], [24, 48]],
	Array.from({ length: 20 }, (_, i) => Array.from({ length: 1 + i * 7 % 5 }, (_, k) => 24 + (i * 40 + k * 56) % 96))];

test("lessons of any size share the disc without touching", () => {
	for (const library of libraries) {
		const rooms = library.flatMap((sizes, i) => sizes.map(r => ({ r, group: "g" + i }))), map = arrange(rooms), { radius, spots } = map;
		assert.equal(spots.length, rooms.length);
		assert.deepEqual(arrange(rooms), map, "the same map every time");
		spots.forEach((p, i) => {
			assert.ok(Math.hypot(p.x, p.y) + rooms[i]!.r <= radius + 1, "inside the rim");
			spots.slice(i + 1).forEach((q, k) => assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= rooms[i]!.r + rooms[i + 1 + k]!.r - 1, "side by side"));
		});
	}
});

test("each subject gets one connected area, and borders run exactly between them", () => {
	const side = 140;
	for (const library of libraries) {
		// Lessons of a subject arrive between those of the others.
		const rooms = library.flatMap((sizes, i) => sizes.map((r, k) => ({ r, group: "g" + i, k }))).sort((a, b) => a.k - b.k);
		const { radius, spots, borders } = arrange(rooms), lessons = spots.map((p, i) => ({ ...p, r: rooms[i]!.r }) as SkyLesson);
		const subject = (x: number, y: number) => rooms[lessonAt({ lessons }, x, y)]!.group;
		const step = 2 * radius / side, inside = (x: number, y: number) => Math.hypot(x, y) < radius - step;
		const cells = new Map<string, string>(), at = (n: number) => (n - side / 2) * step;
		for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) if (inside(at(i), at(j))) cells.set(i + "/" + j, subject(at(i), at(j)));
		const parts: string[] = [], seen = new Set<string>();
		for (const [cell, group] of cells) {
			if (seen.has(cell)) continue;
			parts.push(group);
			for (const open = [cell]; open.length;) {
				const next = open.pop()!, [i, j] = next.split("/").map(Number) as [number, number];
				if (seen.has(next) || cells.get(next) !== group) continue;
				seen.add(next);
				open.push(`${i + 1}/${j}`, `${i - 1}/${j}`, `${i}/${j + 1}`, `${i}/${j - 1}`);
			}
		}
		assert.deepEqual(parts.toSorted(), [...new Set(rooms.map(r => r.group))].toSorted());

		for (const [x1, y1, x2, y2] of borders) {
			const length = Math.hypot(x2 - x1, y2 - y1), x = (x1 + x2) / 2, y = (y1 + y2) / 2, dx = -(y2 - y1) / length * 1e-6, dy = (x2 - x1) / length * 1e-6;
			assert.ok(Math.max(Math.hypot(x1, y1), Math.hypot(x2, y2)) <= radius + 1e-6);
			assert.notEqual(subject(x + dx, y + dy), subject(x - dx, y - dy));
		}
		const crossed = (x: number, y: number) => borders.some(([x1, y1, x2, y2]) => {
			const at = x1 + (y - y1) / (y2 - y1) * (x2 - x1);
			return (y1 - y) * (y2 - y) <= 0 && at >= x - 1e-6 && at <= x + step + 1e-6;
		});
		for (const [cell, group] of cells) {
			const [i, j] = cell.split("/").map(Number) as [number, number], beside = cells.get(`${i + 1}/${j}`);
			if (beside && beside !== group) assert.ok(crossed(at(i), at(j)), "no step from one subject to another without a border");
		}
	}
});

const total = (sky: Sky, kind: 0 | 1) => sky.slots.reduce((sum, slot) => sum + slot[kind], 0);
const everything = () => {
	const nodes = [...ideas, idea("n_two", "two", "m", at(30)), idea("n_note", "src_1", "", at(12)), idea("n_gone", "deleted", "m", at(13)), idea("n_old", "", "", at(14))];
	const chains = [chain("arg_1", ["n_feedback", "n_before"], "n_bridge"), chain("arg_2", ["n_feedback"], "n_bridge"), chain("arg_3", ["n_bridge"], "n_feedback"),
		chain("arg_4", ["n_two", "n_missing"], "n_two")];
	const subject = { id: "folder", name: "Motion" };
	const sources = [plain("two", 30, { subject }), plain("src_1", 12, { kind: "notes" }), plain("empty", 5), plain("drill", 21, { kind: "practice" }),
		{ ...skySource(one, [first, apply], ideas, now), subject }];
	const answers = [{ chatId: "one", at: at(3, 10), concepts: [] }, { chatId: "drill", at: at(21), concepts: ["n_unknown", "n_two"] },
		{ chatId: "drill", at: at(21), concepts: [] }];
	return { nodes, chains, sources, answers };
};
const build = ({ nodes, chains, sources, answers } = everything()) => buildSky({ nodes, chains }, sources, answers, now)!;

test("the sky shows every saved idea and answer once, in the lesson it came from", () => {
	const sky = build();
	assert.deepEqual(sky.lessons.map(l => [l.id, l.kind]), [["one", "lesson"], ["src_1", "notes"], ["other", "other"], ["two", "lesson"]]);
	assert.equal(sky.lessons[2]!.title, "Other ideas");
	assert.deepEqual(sky.subjects.map(({ id, name, lessons }) => [id, name, lessons]), [["folder", "Motion", [0, 3]], ["src_1", "Lesson src_1", [1]], ["other", "Other ideas", [2]]]);
	assert.equal(new Set(sky.ideas.map(i => i.id)).size, 11);
	assert.equal(sky.ideas.length, 11);
	const home = (id: string) => sky.lessons[sky.ideas.find(i => i.id === id)!.lesson]!.id;
	assert.deepEqual(["n_feedback", "n_note", "n_gone", "n_old", "n_two"].map(home), ["one", "src_1", "other", "other", "two"]);
	assert.deepEqual([total(sky, 0), total(sky, 1)], [11, 3]);
	const work = (id: string) => sky.lessons.find(l => l.id === id)!.work;
	assert.deepEqual(work("two"), [[21, 1], [30, 1]], "practice counts for the lesson that taught the idea");
	assert.deepEqual(work("one"), [[0, 1], [2, 1], [3, 1], [6, 1], [9, 4]]);
	const link = (from: string, to: string) => sky.links.filter(([a, b]) => sky.ideas[a]!.id === from && sky.ideas[b]!.id === to).length;
	assert.equal(sky.links.length, 2, "one line for a pair of ideas, however many chains join it");
	assert.equal(link("n_before", "n_bridge"), 1);
	assert.equal(sky.ideas.find(i => i.id === "n_bridge")!.size, 3);
	assert.equal(sky.ideas.find(i => i.id === "n_note")!.size, 0);
});

test("ideas gather around the star of their topic, inside their own lesson", () => {
	const sky = build();
	for (const i of sky.ideas) {
		const l = sky.lessons[i.lesson]!, star = i.topic === undefined ? undefined : l.topics[i.topic]!;
		assert.ok(Math.hypot(i.x - l.x, i.y - l.y) <= l.r, "inside its lesson");
		if (star) assert.ok(Math.hypot(i.x - star.x, i.y - star.y) < 12, "near its topic");
		assert.ok(l.topics.every(t => Math.hypot(i.x - t.x, i.y - t.y) > 3), "clear of every star");
		assert.ok(i.at >= l.at && i.at < skyEnd(sky));
	}
	for (const l of sky.lessons) assert.ok(Math.hypot(l.x, l.y) + l.r <= sky.radius + 1);
	for (const s of sky.subjects) for (const l of s.lessons.map(i => sky.lessons[i]!)) assert.ok(Math.hypot(l.x - s.x, l.y - s.y) + l.r <= s.r + 1);
	assert.ok(nearest(sky.ideas) > 1);
	const slots = sky.ideas.map(i => i.at);
	assert.deepEqual(slots, slots.toSorted((a, b) => a - b), "in the order they were learned");
});

test("new work never rearranges the stars of a lesson", () => {
	const shape = (sky: Sky) => sky.lessons.find(l => l.id === "one")!.topics.map((t, _, [origin]) => [t.x - origin!.x, t.y - origin!.y]);
	const before = shape(build()), more = everything();
	more.sources[4] = { ...skySource(one, [first, practice, apply, later], [...ideas, idea("n_new", "one", "feedback", at(39))], now) };
	more.nodes.push(idea("n_new", "one", "feedback", at(39)), idea("n_newer", "two", "m", at(40)));
	const after = shape(build(more));
	before.forEach(([x, y], i) => assert.ok(Math.hypot(x! - after[i]![0]!, y! - after[i]![1]!) < 0.3));
	assert.deepEqual(build(), build());
});

test("an empty history has no sky, and unfinished plans still show", () => {
	assert.equal(buildSky({ nodes: [], chains: [] }, [], [], now), undefined);
	assert.equal(buildSky({ nodes: [], chains: [] }, [plain("empty", 1)], [], now), undefined);
	const sky = buildSky({ nodes: [], chains: [] }, [skySource(lesson("new", 40), [], [], now)], [], now)!;
	assert.equal(sky.lessons[0]!.topics.length, 4);
	assert.ok(sky.lessons[0]!.topics.every(t => !t.steps.length));
	assert.deepEqual([sky.today, sky.size, sky.unit, sky.start], [0, 14, 1, "2026-04-11"]);
	assert.deepEqual(sky.slots, [[0, 0]]);
});

test("the dial counts calendar days across a clock change, then weeks and four weeks", () => {
	const since = (days: number) => {
		const from = new Date(2026, 3, 11 - days, 0, 30).getTime();
		return buildSky({ nodes: [idea("n_first", "one", "", from), idea("n_last", "one", "", at(40, 0, 1))], chains: [] }, [{ ...plain("one", 0), created: from }], [], now)!;
	};
	const month = since(40);
	assert.deepEqual([month.start, month.unit, month.today, month.size], ["2026-03-02", 1, 40, 41]);
	assert.deepEqual(month.slots.flatMap(([n], i) => n ? [i] : []), [0, 40], "half past midnight belongs to the new day");
	assert.deepEqual([since(179).unit, since(180).unit, since(1259).unit, since(1260).unit], [1, 7, 7, 28]);
	const years = since(1600);
	assert.equal(years.today, Math.floor(1600 / 28));
	assert.equal(total(years, 0), 2);
	assert.equal(slotDate(years, 0).toDateString(), new Date(2026, 3, 11 - 1600).toDateString());
	assert.equal(slotDate(month, 27).toDateString(), new Date(2026, 2, 29).toDateString());
	assert.equal(slotDate(month, 28).toDateString(), new Date(2026, 2, 30).toDateString());
	assert.equal(slotDate(month, 40).toDateString(), new Date(now).toDateString());
});

test("a near target extends the dial, while a distant one would squeeze the past", () => {
	const nodes = [idea("n", "one", "", at(0))];
	const until = (...targets: string[]) => buildSky({ nodes: [...nodes, ...targets.map((_, i) => idea("n" + i, "t" + i, "", at(1)))], chains: [] },
		[plain("one", 0), ...targets.map((target, i) => plain("t" + i, 1, { target }))], [], now)!;
	const near = until("2026-04-20", "2026-04-20", "2026-03-20");
	assert.equal(near.size, near.today + 1 + 9);
	assert.deepEqual(near.marks, [{ slot: 18, date: "2026-03-20", lessons: ["t2"] }, { slot: 49, date: "2026-04-20", lessons: ["t0", "t1"] }]);
	const far = until("2027-04-20");
	assert.equal(far.size, far.today + 1);
	assert.deepEqual(far.marks, []);
	assert.equal(far.lessons.find(l => l.id === "t0")!.target, "2027-04-20", "the lesson still names it");
	assert.equal(daysUntil(near, "2026-04-20", new Date(now)), 9);
	assert.equal(daysUntil(near, "2026-04-11", new Date(now)), 0);
	assert.equal(daysUntil(near, "2026-03-28", new Date(2026, 2, 30, 0, 5)), -2);
	assert.equal(daysUntil(near, "2026-03-30", new Date(2026, 2, 28, 23, 59)), 2, "the short day still counts as one");
});

test("the dial turns a pointer into a saved moment and rests on today", () => {
	const sky = { size: 50, today: 40 }, place = (value: number) => dialPosition(sky, Math.cos(dialAngle(sky, value)) * 7, Math.sin(dialAngle(sky, value)) * 7);
	for (let day = 0; day <= 41; day += 0.5) assert.ok(Math.abs(place(day) - day) < 1e-9);
	assert.equal(place(45), 41);
	assert.equal(place(50), 41);
	assert.equal(dialPosition(sky, 0.001, -1), 0, "just past twelve is the first day");
	assert.equal(dialPosition(sky, -0.001, -1), 41, "just before twelve is today");
	assert.ok(dialAngle(sky, 0) > -Math.PI / 2 && dialAngle(sky, 50) < Math.PI * 1.5);
});

test("a replay runs from the first day to today and lingers on days with work", () => {
	const sky = { today: 3, slots: [[0, 0], [30, 6], [0, 0], [1, 0]] as [number, number][] };
	const shares = Array.from({ length: 201 }, (_, i) => replayAt(sky, i / 200));
	assert.equal(shares[0], 0);
	assert.equal(shares.at(-1), 4);
	assert.ok(shares.every((value, i) => !i || value >= shares[i - 1]!));
	const spent = [0, 1, 2, 3].map(day => shares.filter(value => Math.floor(value) === day).length);
	assert.ok(spent[1]! > spent[3]! && spent[3]! > spent[0]! && Math.abs(spent[0]! - spent[2]!) <= 1);
	assert.equal(replayAt(sky, -1), 0);
	assert.equal(replayAt(sky, 2), 4);
});

test("counts follow the dial and leave mock exams out, as the plan does", () => {
	const sky = build();
	assert.deepEqual(skyCounts(sky, 0), { ideas: 0, started: 0, topics: 3 });
	assert.deepEqual(skyCounts(sky, skyEnd(sky)), { ideas: 11, started: 3, topics: 3 });
	assert.deepEqual(skyCounts(sky, 6.99), { ideas: 3, started: 2, topics: 3 });
	assert.deepEqual(skyCounts(sky, skyEnd(sky), [0]), { ideas: 7, started: 3, topics: 3 });
	assert.deepEqual(skyCounts(sky, skyEnd(sky), [2]), { ideas: 2, started: 0, topics: 0 });
});
