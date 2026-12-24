/** The Progress view on desktop, with synthetic lessons and no canvas. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { StudyToday } from "../components/study-today.tsx";
import { Beads, CardField, cardsPerDot, Certainty, MemoryCurve } from "../components/progress/progress-charts.tsx";
import { bySoonest, type ProgressReport } from "../components/progress/progress-rail.tsx";
import { closeUp, SkyPainter, stageFor, wide, type Frame, type Tones } from "../components/progress/sky-paint.ts";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import type { GraphNode } from "../src/core/contracts/graph.ts";
import { retentionReport, type Check } from "../src/core/retention.ts";
import { sessionProgress } from "../src/core/session-progress.ts";
import { buildSky, skySource, type Sky, type SkySource } from "../src/core/sky.ts";
import { skyEnd } from "../src/core/sky-view.ts";
import { studyReport, type Observation } from "../src/core/study.ts";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const hour = 3_600_000, day = 24 * hour, now = Date.now(), ago = (days: number) => now - days * day;
const prose = (id: string, timestamp: number) => ({ ...fauxAssistantMessage([fauxText("Explanation")]), id, timestamp });
const pose = (id: string, nodeId: string, timestamp: number) =>
	({ ...fauxAssistantMessage([fauxToolCall("quiz", { type: "check", nodeId, question: "Why?" }, { id })], { stopReason: "toolUse" }), id, timestamp });
const chat: ChatRecord = { ...cuedCheck, sideChats: undefined, id: "chat_rates", title: "Rates of change", createdAt: new Date(ago(30)).toISOString(),
	tree: { version: 1, nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }, { id: "m", title: "Mock exam" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "m" }] },
	messages: [prose("taught", ago(29)), pose("q", "a", ago(29))] };
const idea = (id: string, name: string, chatId: string, messageId: string, days: number): GraphNode =>
	({ id, name, statement: "Statement about " + name, aliases: [], createdAt: new Date(ago(days)).toISOString(), provenance: [{ chatId, messageId }] });
const nodes = [idea("n_slope", "Slope", chat.id, "taught", 29), idea("n_units", "Units cancel", chat.id, "taught", 28), idea("n_loose", "Loose end", "deleted", "", 3)];
const chains = [{ id: "arg", premises: ["n_units"], conclusion: "n_slope", createdAt: chat.createdAt, provenance: [] }];
const start: Check = { chatId: chat.id, nodeId: "a", title: "Rates", answerId: "start", posed: ago(28), at: ago(28) + 1, checkpoint: "start", scorePercent: 40, grade: "partial", confidence: 80 };
const checks: Check[] = [start, { ...start, answerId: "drill", checkpoint: undefined, posed: ago(27), at: ago(27) + 1 },
	{ ...start, answerId: "apply", checkpoint: "apply", posed: ago(26), at: ago(26) + 1, grade: "independent", scorePercent: 100, question: "Find the **rate**." }];
const answers: Observation[] = [
	{ chatId: chat.id, at: ago(28), label: "Checked", detail: "Because the units match", concepts: ["n_slope"], confidence: 95, correct: true },
	{ chatId: chat.id, at: ago(27), label: "Missed", detail: "They add up", concepts: ["n_units"], confidence: 100, correct: false, focus: "repair" },
];
function report(extra: Partial<ProgressReport> = {}): ProgressReport {
	const sky = buildSky({ nodes, chains }, [skySource(chat, checks, nodes.slice(0, 2), now)], answers, now);
	return { ...studyReport(nodes, chains, answers, new Set([chat.id])), titles: { [chat.id]: chat.title }, sessions: [sessionProgress(chat, checks, now)],
		retention: retentionReport(checks), cards: { active: 12, rated: 7, again: 2, reviews: 11 }, sky, ...extra };
}

async function open(load: () => Response | Promise<Response>, disabled = false) {
	const prepared: [string[], string][] = [];
	const f = await mountPluginChrome({ activate() {} }, <StudyToday prepare={(picks, prompt) => prepared.push([picks.map(p => p.id), prompt])} disabled={disabled} />, {
		pathname: "/", fetch: async url => { assert.equal(url, "/api/study"); return load(); },
		prepareDom(dom) {
			const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
			Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} } });
			Object.assign(dom.window, { getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }), matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
			return () => { if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer); else Reflect.deleteProperty(globalThis, "ResizeObserver"); };
		},
	});
	const dialog = document.querySelector("dialog")!;
	dialog.showModal = () => { dialog.open = true; };
	dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new window.Event("close")); };
	const text = () => dialog.textContent!.replace(/\s+/g, " ");
	const button = (name: string | RegExp) => {
		const found = [...dialog.querySelectorAll("button")].find(b => typeof name === "string" ? b.textContent!.trim() === name || b.getAttribute("aria-label") === name : name.test(b.textContent!));
		assert.ok(found, "button " + name);
		return found;
	};
	const press = (name: string | RegExp) => f.click(button(name));
	const type = async (value: string) => {
		const input = dialog.querySelector<HTMLInputElement>('input[type="search"]')!;
		await act(async () => {
			input.focus();
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
			// React was imported before linkedom, so use its legacy change-event path.
			input.dispatchEvent(new window.Event("keyup", { bubbles: true }));
		});
	};
	const toggle = async () => {
		const box = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
		box.checked = !box.checked;
		await f.click(box);
	};
	/** Returns whether the view used the key itself. */
	const escape = async () => {
		const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
		await act(async () => { document.dispatchEvent(event); });
		return event.defaultPrevented;
	};
	await f.click(document.querySelector<HTMLButtonElement>("button")!);
	return { ...f, dialog, prepared, text, button, press, type, toggle, escape };
}

test("Progress opens on saved numbers and leads from a session to its topic, an idea and practice", async () => {
	const f = await open(() => Response.json(report()));
	try {
		assert.equal(f.dialog.open, true);
		assert.match(f.text(), /3 ideas/);
		assert.match(f.text(), /1 of 2 planned topics started/, "the mock exam is not a study topic");
		assert.match(f.text(), /When you feel sure, you’re right 1 of 2 times/);
		assert.match(f.text(), /7 of 12 flashcards rated/);
		assert.match(f.text(), /11 reviews in 14 days\. 2 last rated Again\./);
		assert.ok(f.dialog.querySelector(`a[href="/chat/${chat.id}"]`), "the next check opens its session");
		await f.press(/^Rates of change1 of 2/);
		assert.match(f.text(), /1 topic ahead/);
		assert.match(f.text(), /2 ideas/);
		assert.match(f.text(), /3\. Mock exam/);
		await f.press(/^1\. Rates/);
		assert.match(f.text(), /100% · Recheck/);
		assert.match(f.text(), /\+60 percentage points from the starting check/);
		assert.match(f.text(), /2 ideas from this topic/);
		assert.match(f.text(), /Find the \*\*rate\*\*\./);
		await f.press("Units cancel");
		assert.match(f.text(), /Statement about Units cancel/);
		assert.match(f.text(), /Connected ideas ?Slope/);
		assert.match(f.text(), /Missed, 100% sure/);
		await f.press("Practice this idea");
		assert.deepEqual(f.prepared.map(([ids]) => ids), [["n_units"]]);
		assert.match(f.prepared[0]![1], /fresh problem/);
		assert.equal(f.dialog.open, false);
	} finally { await f.close(); }
});

test("Escape steps back one page at a time and then leaves the view alone", async () => {
	const f = await open(() => Response.json(report()));
	try {
		await f.press(/^Rates of change1 of 2/);
		await f.press(/^1\. Rates/);
		await f.type("slope");
		assert.match(f.text(), /1 match/);
		assert.equal(await f.escape(), true);
		assert.match(f.text(), /100% · Recheck/, "clearing a search returns to the open page");
		assert.equal(await f.escape(), true);
		assert.match(f.text(), /1 topic ahead/);
		assert.equal(await f.escape(), true);
		assert.match(f.text(), /Everything saved/);
		assert.equal(await f.escape(), false, "the dialog closes itself");
	} finally { await f.close(); }
	const closed = await open(() => Response.json(report()));
	try {
		await closed.press("Close");
		assert.equal(await closed.escape(), false, "a closed view never takes the key");
	} finally { await closed.close(); }
});

test("search covers names and statements across every lesson", async () => {
	const f = await open(() => Response.json(report()));
	try {
		await f.type("  STATEMENT about l ");
		assert.match(f.text(), /1 match/);
		await f.press(/^Loose end/);
		assert.match(f.text(), /Statement about Loose end/);
		assert.match(f.text(), /Other ideas/, "ideas of a deleted session keep a place");
		await f.type("zebra");
		assert.match(f.text(), /0 matches/);
		assert.match(f.text(), /Try another word/);
	} finally { await f.close(); }
});

test("confident misses can be opened and widened to every answer", async () => {
	const f = await open(() => Response.json(report()));
	try {
		await f.press("See 1 confident miss");
		assert.match(f.text(), /They add up/);
		assert.doesNotMatch(f.text(), /Because the units match/);
		await f.toggle();
		assert.match(f.text(), /Because the units match/);
	} finally { await f.close(); }
});

test("loading, failure, an empty history and missing cards each say what is going on", async () => {
	let settle!: (response: Response) => void, calls = 0;
	const f = await open(() => { calls++; return new Promise<Response>(resolve => { settle = resolve; }); });
	const answer = async (response: Response) => { await act(async () => { settle(response); await new Promise(resolve => setTimeout(resolve, 5)); }); };
	try {
		assert.match(f.text(), /Reading your saved work…/);
		await answer(new Response(null, { status: 500 }));
		assert.match(f.text(), /Couldn’t load your history\./);
		await f.press("Try again");
		assert.equal(calls, 2);
		assert.match(f.text(), /Reading your saved work…/);
		await answer(Response.json(report({ sky: undefined, sessions: [], cards: undefined, concepts: [], timeline: [], mix: [], confident: 0, misses: 0, retention: retentionReport([]) })));
		assert.match(f.text(), /Your sky is still empty/);
		assert.match(f.text(), /Start a teaching session with a goal/);
		assert.match(f.text(), /Card results unavailable/);
		assert.match(f.text(), /Starts from a 15 min estimate/);
	} finally { await f.close(); }
	const busy = await open(() => Response.json(report()), true);
	try {
		assert.match(busy.text(), /Finish or clear the current draft/);
		assert.equal(busy.button("Practice this idea").disabled, true);
	} finally { await busy.close(); }
});

const marks = (markup: string, tag: string) => markup.match(new RegExp("<" + tag + "\\b", "g"))?.length ?? 0;

test("every graded answer, card and review keeps its own dot", () => {
	const graded = [...Array.from({ length: 140 }, (_, i) => ({ confidence: 70 + i % 2 * 30, correct: i % 3 > 0 })), { confidence: 12, correct: false }, { confidence: 50, correct: true }];
	assert.equal(marks(renderToStaticMarkup(<Certainty answers={graded} />), "circle"), 142);
	const deck = (active: number) => ({ active, rated: Math.floor(active / 2), again: 3, reviews: 0 });
	assert.equal(marks(renderToStaticMarkup(<CardField cards={deck(900)} />), "circle"), 900);
	assert.equal(marks(renderToStaticMarkup(<CardField cards={deck(2500)} />), "circle"), 834);
	assert.deepEqual([1, 900, 901, 2500].map(n => cardsPerDot(deck(n))), [1, 1, 2, 3]);
	const beads = renderToStaticMarkup(<Beads lesson={report().sky!.lessons[0]!} at={Infinity} />);
	assert.equal(marks(beads, "g"), 3);
});

test("the forgetting curve shows each review and never lets axis labels touch", () => {
	for (const gaps of [[], [0.5, 1, 20], [20, 20, 20, 1440], [60 * 24 * 40, 5], [60 * 24 * 400]]) {
		let time = 0;
		const reviews: Check[] = [{ ...start, checkpoint: undefined, posed: 0, at: 0 }, ...gaps.map((minutes, i): Check => {
			const posed = time + minutes * 60_000;
			time = posed + 1000;
			return { ...start, checkpoint: undefined, task: "why", answerId: "r" + i, posed, at: time, grade: i % 2 ? "missed" : "independent" };
		})];
		const curve = retentionReport(reviews), markup = renderToStaticMarkup(<MemoryCurve report={curve} />);
		assert.equal(marks(markup, "circle"), 1 + curve.stats.count);
		const labels = [...markup.matchAll(/<text x="([\d.]+)" y="152"[^>]*>([^<]+)</g)].map(m => ({ x: Number(m[1]), half: m[2]!.length * 3.1 })).sort((a, b) => a.x - b.x);
		assert.ok(labels.length >= 3);
		labels.forEach((l, i) => {
			assert.ok(l.x - l.half >= 40 && l.x + l.half <= 364, "inside the plot");
			if (i) assert.ok(l.x - l.half > labels[i - 1]!.x + labels[i - 1]!.half, "apart from its neighbour");
		});
	}
});

test("sessions are listed by their next target, then in the order of the report", () => {
	const { sessions: [session] = [], sky } = report(), date = (days: number) => new Date(now + days * day).toISOString().slice(0, 10);
	const named = (id: string, days?: number, reached = false) => ({ ...session!, id, targetDate: days === undefined ? undefined : date(days), targetReached: reached });
	const list = [named("none"), named("late", 40), named("past", -3, true), named("soon", 4), named("last")];
	assert.deepEqual(bySoonest(list, sky, new Date(now)).map(s => s.id), ["soon", "late", "none", "past", "last"]);
});

// ─── The painter, on a canvas that refuses broken numbers ───────────────────

const tones: Tones = { dark: true, disc: ["#000000", "#000000"], ink: "rgba(1,1,1,1)", text: "#fff", sub: "#888", next: "#00f",
	age: [[0, 0, 0], [255, 255, 255]], glow: [[0, 0, 0], [255, 255, 255]], mark: { confirmed: "rgba(1,1,1,1)", recheck: "rgba(1,1,1,1)", weak: "rgba(1,1,1,1)" } };
function surface() {
	const words: string[] = [], check = (name: string, value: unknown) => { if (typeof value === "number") assert.ok(Number.isFinite(value), `${name} got ${value}`); };
	const context = new Proxy<Record<string, unknown>>({ globalAlpha: 1 }, {
		get: (state, key: string) => key in state ? state[key] : (...args: unknown[]) => {
			args.forEach(value => check(key, value));
			if (key === "fillText") words.push(String(args[0]));
			return key === "measureText" ? { width: String(args[0]).length * 6 } : { addColorStop: (stop: number) => check("stop", stop) };
		},
		set: (state, key: string, value) => { check(key, value); state[key] = value; return true; },
	});
	return { context: context as unknown as CanvasRenderingContext2D, words };
}
/** Many lessons, ideas without a plan, a single star and a long history. */
function skies(): Sky[] {
	const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: "t" + i, title: "A topic with quite a long name " + i }));
	const lesson = (id: string, n: number, days: number, target?: string): SkySource => skySource({ ...chat, id, title: "Lesson about " + id, createdAt: new Date(ago(days)).toISOString(), targetDate: target,
		tree: { version: 1, nodes: plan(n), edges: plan(n).slice(1).map((t, i) => ({ from: "t" + i, to: t.id })) }, messages: plan(n).slice(0, n / 2).map((t, i) => pose("p" + i, t.id, ago(days))) }, [], [], now);
	const loose = (id: string, kind: SkySource["kind"]): SkySource => ({ id, kind, title: "Collected " + kind, created: ago(5), topics: [], edges: [], about: new Map() });
	const many = Array.from({ length: 60 }, (_, i) => idea("n" + i, "Idea " + i, ["alpha", "src_1", "gone"][i % 3]!, "", i % 30));
	const soon = new Date(now + 9 * day).toISOString().slice(0, 10);
	return [report().sky!,
		buildSky({ nodes: many, chains: [{ id: "x", premises: ["n0", "n1"], conclusion: "n3", createdAt: chat.createdAt, provenance: [] }] },
			[lesson("alpha", 24, 40, soon), lesson("beta", 9, 12, soon), lesson("gamma", 1, 2), loose("src_1", "notes")], [{ chatId: "beta", at: ago(1), concepts: [] }], now)!,
		buildSky({ nodes: [idea("only", "Only one", "gone", "", 0)], chains: [] }, [], [], now)!,
		buildSky({ nodes: [idea("old", "Old", "src_1", "", 1500)], chains: [] }, [loose("src_1", "notes")], [], now)!];
}

function offscreen(t: TestContext) {
	const saved = Object.fromEntries(["document", "ImageData"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	t.after(() => { for (const [key, value] of Object.entries(saved)) if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); });
	Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) },
		ImageData: class { data: Uint8ClampedArray; constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4); } } });
}

test("the painter draws every kind of sky at every moment without a broken number", t => {
	offscreen(t);
	for (const sky of skies()) for (const [width, height] of [[1028, 840], [560, 708]] as const) {
		const { context, words } = surface(), painter = new SkyPainter(context, sky, stageFor(width, height), tones, { sans: "Sans", serif: "Serif" });
		const base: Frame = { at: skyEnd(sky), from: wide, to: wide, flight: 1, flare: false };
		for (const at of [0, 0.5, sky.today / 2, skyEnd(sky)]) painter.draw({ ...base, at, flare: true, hover: { lesson: 0 } });
		painter.draw({ ...base, found: new Set([0]) });
		sky.lessons.forEach((lesson, i) => {
			const near = closeUp(sky, i), first = sky.ideas.findIndex(idea => idea.lesson === i);
			for (const flight of [0, 0.3, 0.8, 1]) painter.draw({ ...base, to: near, flight });
			painter.draw({ ...base, from: near, to: wide, flight: 0.5 });
			painter.draw({ ...base, from: near, to: near, topic: lesson.topics.length ? 0 : undefined, idea: first < 0 ? undefined : first, hover: { lesson: i, topic: lesson.topics.length ? 0 : undefined } });
			if (lesson.topics.some(topic => topic.steps.length)) assert.ok(words.some(word => lesson.topics.some(topic => topic.title.startsWith(word))), "started topics are named");
		});
	}
});

test("the rim leaves out a month name that a target date would cross", t => {
	offscreen(t);
	const first = new Date(2026, 1, 20, 12), rim = (target?: string) => {
		const { context, words } = surface(), source: SkySource = { id: "one", kind: "lesson", title: "One", created: first.getTime(), target, topics: [], edges: [], about: new Map() };
		const sky = buildSky({ nodes: [{ ...idea("n", "N", "one", "", 0), createdAt: first.toISOString() }], chains: [] }, [source], [], new Date(2026, 2, 13, 18).getTime())!;
		new SkyPainter(context, sky, stageFor(1028, 840), tones, { sans: "Sans", serif: "Serif" }).draw({ at: skyEnd(sky), from: wide, to: wide, flight: 1, flare: false });
		return ["FEB", "MAR"].filter(month => words.join("").includes(month));
	};
	assert.deepEqual(rim(), ["FEB", "MAR"]);
	assert.deepEqual(rim("2026-03-07"), ["FEB"], "the middle of the days shown in March");
	assert.deepEqual(rim("2026-03-13"), ["FEB", "MAR"], "a pin beside the name leaves it alone");
});

test("a pointer finds the star, idea, lesson or date under it", () => {
	for (const sky of skies()) {
		const painter = new SkyPainter(surface().context, sky, stageFor(1028, 840), tones, { sans: "Sans", serif: "Serif" }), { stage } = painter, end = skyEnd(sky);
		sky.lessons.forEach((lesson, i) => {
			const near = closeUp(sky, i), [x, y] = painter.place({ lesson: i }, wide), over = painter.hit(x, y, wide, end);
			assert.ok(over && over !== "dial" && over.lesson === i);
			lesson.topics.forEach((_, topic) => {
				const [tx, ty] = painter.place({ lesson: i, topic }, near);
				assert.deepEqual(painter.hit(tx, ty, near, end), { lesson: i, topic });
				assert.ok(Math.hypot(tx - stage.x, ty - stage.y) < stage.r, "a close-up shows its whole plan");
			});
			sky.ideas.forEach((item, index) => {
				if (item.lesson !== i) return;
				const [ix, iy] = painter.place({ lesson: i, idea: index }, near), hit = painter.hit(ix, iy, near, end);
				assert.ok(hit && hit !== "dial" && (hit.idea !== undefined || hit.topic !== undefined));
			});
			assert.equal(painter.hit(x, y, wide, -1), undefined, "nothing shows before it was saved");
		});
		assert.equal(painter.hit(stage.x, stage.y - stage.r - stage.band / 2, wide, end), "dial");
		assert.equal(painter.hit(1, 1, wide, end), undefined);
	}
});

test("the disc stays on screen and clear of the heading and the legend", () => {
	for (let width = 320; width <= 2200; width += 47) for (let height = 420; height <= 1500; height += 53) {
		const { x, y, r, band, tall, corner } = stageFor(width, height), outer = r + band;
		assert.ok(r > 0 && x - outer >= 0 && x + outer <= width && y - outer >= 0 && y + outer + tall <= height + 1, `${width} × ${height}`);
		if (corner) assert.ok(Math.hypot(x - 236, y - 128) >= outer, `heading at ${width} × ${height}`);
		else assert.ok(y - outer - tall >= 90, `stacked heading at ${width} × ${height}`);
	}
});
