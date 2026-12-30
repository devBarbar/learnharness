/** The desktop home: the Next card, the practice menu and the Options row. */
import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { NextSteps } from "../components/next-steps.tsx";
import { PracticeMenu } from "../components/practice-menu.tsx";
import { SessionOptions } from "../components/session-options.tsx";
import { useSessionSources } from "../components/lesson-sources.tsx";
import { saveDraft } from "../components/question-drafts.ts";
import type { NextStep, StudyReport } from "../src/core/index.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { memoryStorage } from "./helpers/memory-storage.ts";

const check: NextStep = { kind: "check", id: "chat_a", label: "Follow-up check", title: "Pages", lesson: "Memory", reason: "It is due.",
	note: "The question you left open is set aside.", question: "call_1", action: "Take the check" };
const lesson: NextStep = { kind: "lesson", id: "chat_b", label: "Your lesson", title: "Remainders", reason: "Carry on.", action: "Continue" };
const cards: NextStep = { kind: "cards", label: "Flashcards", title: "3 cards due", reason: "", action: "Review cards" };

async function mount(children: React.ReactNode, answer: (url: string, body: unknown) => Response | Promise<Response>, plugins = [pluginInfo("flashcards")]) {
	const paths: string[] = [];
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push(path: string) { paths.push(path); }, replace() {}, async prefetch() {} };
	const f = await mountPluginChrome({ activate() {} }, <AppRouterContext.Provider value={router}>{children}</AppRouterContext.Provider>, {
		pathname: "/", catalogFetch: async () => Response.json({ plugins, directory: "" }),
		fetch: async (url, init) => answer(String(url), init?.body && JSON.parse(String(init.body))) });
	const button = (name: string) => {
		const found = [...document.querySelectorAll("button")].find(b => b.textContent!.trim().startsWith(name));
		assert.ok(found, "button " + name);
		return found;
	};
	return { ...f, paths, button, text: () => document.body.textContent!, press: (name: string) => f.click(button(name)) };
}

test("the first step is the card, the others are rows, and a refused check loads the list again", async () => {
	const restore = memoryStorage();
	saveDraft("chat_a", "call_1", { values: [], otherSelected: false, dontKnow: false, thinking: "Half a thought", other: "", text: "" });
	const sent: unknown[] = [];
	let loads = 0;
	const f = await mount(<NextSteps focusTopic={() => {}} />, (url, body) => {
		if (!body) { assert.equal(url, "/api/study?view=next"); loads++; return Response.json({ next: [{ ...check, title: loads > 1 ? "Frames" : "Pages" }, lesson, cards] }); }
		sent.push(body);
		return sent.length > 1 ? Response.json({ id: "chat_a" }) : Response.json({ error: "This check changed in the meantime." }, { status: 409 });
	});
	try {
		assert.equal(document.querySelector("h2")!.textContent, "Pages");
		for (const text of ["Follow-up check", "Memory", "It is due.", "is set aside"]) assert.ok(f.text().includes(text), text);
		await f.press("Take the check");
		assert.match(document.querySelector('[role="alert"]')!.textContent!, /changed in the meantime/);
		assert.equal(document.querySelector("h2")!.textContent, "Frames");
		await f.press("Take the check");
		assert.deepEqual(sent[1], { kind: "check", id: "chat_a", title: "Frames", label: "Follow-up check", question: "call_1", draft: "Half a thought" });
		assert.deepEqual(f.paths, ["/chat/chat_a"]);
	} finally { await f.close(); restore(); }
});

test("rows open the lesson and the cards, and a missing model opens setup instead of a check", async () => {
	let setup = 0;
	const f = await mount(<NextSteps focusTopic={() => {}} onSetup={() => setup++} />, () => Response.json({ next: [check, lesson, cards] }));
	try {
		await f.press("Take the check");
		assert.equal(setup, 1);
		await f.press("Your lesson");
		await f.press("Flashcards");
		assert.deepEqual(f.paths, ["/chat/chat_b", "/plugins/flashcards/library"]);
	} finally { await f.close(); }
});

test("mixed practice step calls startNext and routes to the created practice chat", async () => {
	const sent: unknown[] = [];
	const practiceStep: NextStep = { kind: "practice", id: "chat_dm", label: "Mixed practice", title: "Discrete Math", reason: "Mix 4 saved ideas.", action: "Start practice" };
	const otherLesson: NextStep = { kind: "lesson", id: "chat_os", label: "Other lesson", title: "Operating Systems", reason: "Last studied 2 days ago.", action: "Continue" };
	const f = await mount(<NextSteps focusTopic={() => {}} />, (_url, body) => {
		if (!body) return Response.json({ next: [practiceStep, lesson, otherLesson] });
		sent.push(body);
		return Response.json({ id: "chat_mix_1" });
	});
	try {
		await f.press("Start practice");
		assert.deepEqual(sent, [{ kind: "practice", id: "chat_dm", title: "Discrete Math", label: "Mixed practice", question: null }]);
		assert.deepEqual(f.paths, ["/chat/chat_mix_1"]);
	} finally { await f.close(); }
});

test("the card holds its place while loading and offers another try after a failure", async () => {
	let answer!: (response: Response) => void, loads = 0, focused = 0;
	const f = await mount(<NextSteps focusTopic={() => focused++} />, () => ++loads === 1 ? new Promise<Response>(resolve => { answer = resolve; })
		: Response.json({ next: [{ kind: "start", label: "Your first lesson", title: "What next?", reason: "", action: "New session" }] }));
	try {
		assert.ok(document.querySelector('[data-testid="next-loading"]'));
		await act(async () => answer(new Response("", { status: 500 })));
		assert.match(f.text(), /Couldn’t load what’s next\./);
		await f.press("Retry");
		await f.press("New session");
		assert.equal(focused, 1);
	} finally { await f.close(); }
});

const menu = { practice() {}, mixed() {}, draft: false };
const study = (mix: string[]) => ({ mix, concepts: [] }) as unknown as StudyReport;
const about = (b: HTMLButtonElement) => b.querySelector("span")!.textContent!;

test("the practice menu runs all four entries", async () => {
	let practice = 0, mixed: string[] = [];
	const f = await mount(<PracticeMenu {...menu} practice={() => practice++} mixed={report => { mixed = report.mix; }} />, (url, body) => {
		if (body) { assert.deepEqual([url, body], ["/api/study", { kind: "review" }]); return Response.json({ id: "chat_review" }); }
		return Response.json(url === "/api/study" ? study(["a", "b"]) : { due: 1, fresh: 0, resume: false, token: "t" });
	});
	try {
		for (const name of ["Practice", "Mixed practice", "Review cards", "Reasoning review"]) {
			if (!document.querySelector('[data-testid="practice-menu"]')) await f.press("More ways to practise");
			await f.press(name);
		}
		assert.equal(practice, 1);
		assert.deepEqual(mixed, ["a", "b"]);
		assert.deepEqual(f.paths, ["/plugins/flashcards/library", "/chat/chat_review"]);
	} finally { await f.close(); }
});

test("menu entries that can do nothing now are disabled and say why", async () => {
	const f = await mount(<PracticeMenu {...menu} />, url => Response.json(url === "/api/study" ? study(["a"]) : { due: 0, fresh: 0, resume: false, token: null, nextDate: "2027-01-05" }), []);
	try {
		await f.press("More ways to practise");
		assert.equal(f.button("Practice").disabled, false);
		for (const [name, why] of [["Mixed practice", /at least two/], ["Review cards", /Turn on Flashcards/], ["Reasoning review", /Next on 5 January|Next on January 5/]] as const) {
			assert.equal(f.button(name).disabled, true, name);
			assert.match(about(f.button(name)), why);
		}
	} finally { await f.close(); }
});

function Options({ start = "" }: { start?: string }) {
	const [date, setDate] = useState(start);
	return <SessionOptions date={date} setDate={setDate} dated sources={useSessionSources("maths")}><></></SessionOptions>;
}

test("Options says what is set, and shows a problem while it is closed", async () => {
	const year = new Date().getFullYear();
	let broken = false;
	const f = await mount(<Options start={`${year}-03-12`} />, (_url, body) => {
		if ((body as { action: string }).action === "source-folders") return Response.json({ folders: [{ id: "maths", path: "Maths / Algebra" }] });
		return broken ? Response.json({ error: "The folder is gone." }, { status: 500 })
			: Response.json({ revision: "1", sources: [{ path: "/a.pdf" }, { path: "/b.pdf" }, { path: "/lost.pdf" }], unavailable: ["/lost.pdf"] });
	});
	try {
		assert.match(f.button("Options").textContent!, /^Options · (12 March|March 12) · Maths \/ Algebra · 2 sources$/);
		assert.equal(document.querySelector('input[type="date"]'), null);
		assert.match(f.text(), /Skipping 1 unavailable default/);
		await f.press("Options");
		assert.ok(document.querySelector('input[type="date"]') && document.querySelector('select[aria-label="Session folder"]'));
		broken = true;
		await f.press("Reload defaults");
		await f.press("Options");
		assert.equal(document.querySelector("select"), null);
		assert.match(document.querySelector('[role="alert"]')!.textContent!, /The folder is gone/);
		assert.match(f.button("Options").textContent!, /Sources unavailable/);
	} finally { await f.close(); }
});
