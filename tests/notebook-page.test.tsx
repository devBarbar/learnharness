/** The notebook page as the iPad app shows it: connecting, then open, then a check. */
import React, { act } from "react";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", shortCircuit: true, source: "export default {}" } : next(url, context) });
const { NotebookApp } = await import("../components/companion/notebook-app.tsx");

const asked = Date.parse("2026-12-28T10:00:00Z");
const written = { id: "pg_written", kind: "photo", hasContent: true, version: 1, sentVersion: 0, updatedAt: "2026-12-28T09:00:00Z", chapter: { id: "ch_1", title: "Pages", color: "Blue", number: 1 }, number: 1 };

type Request = { resource: string; method: string; body: string };

async function open(pages: object[], check?: number, question?: string) {
	const added: { pageId: string; chapter: unknown }[] = [];
	const saved: { pageId: string; question?: string }[] = [];
	/** Holds back the answer to "add a page" until it is called. */
	let release = () => {};
	let slow: Promise<void> | undefined;
	const reply = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });
	const postMessage = async ({ resource, method, body }: Request) => {
		if (resource === "state") return reply({ chatId: "chat_a", title: "Memory", kind: "teach", busy: false, prompt: null, pages });
		if (method !== "PUT") return resource === "page" ? reply({ strokes: null, parts: [] }) : { status: 200, body: "", image: "image/jpeg" };
		const page = JSON.parse(body);
		(page.baseVersion ? saved : added).push(page);
		if (!page.baseVersion) await slow;
		return reply({ page: { ...page, id: page.pageId, version: 1, sentVersion: 0, updatedAt: new Date().toISOString(), chapter: written.chapter, number: 2 } });
	};
	const f = await mountPluginChrome({ activate() {} }, null, { prepareDom: dom => {
		const stubs = { Event: (dom.window as unknown as { Event: typeof Event }).Event, visualViewport: null, ResizeObserver: class { changed; constructor(changed: () => void) { this.changed = changed; } observe() { this.changed(); } disconnect() {} }, location: { hash: "", origin: "http://localhost", pathname: "/companion" } };
		const saved = Object.keys(stubs).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
		for (const [key, value] of Object.entries(stubs)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		Object.defineProperty(dom.document, "visibilityState", { configurable: true, value: "visible" });
		Object.assign(dom.window, { matchMedia: () => ({ matches: false }), notebookCheck: check, webkit: { messageHandlers: { notebook: { postMessage }, handwriting: { postMessage: async () => "" } } } });
		if (question) Object.assign(dom.window, { notebookQuestion: question });
		// Names are measured on a canvas. This one says every letter is 10 wide, and draws nothing.
		const measureText = (text: string) => ({ width: text.length * 10, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 2 });
		Object.assign(Object.getPrototypeOf(dom.document.createElement("canvas")), { toDataURL: () => "data:image/png;base64,AAAA",
			getContext: () => new Proxy({ measureText } as Record<string, unknown>, { get: (known, key: string) => known[key] ?? (() => {}), set: () => true }) });
		Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { configurable: true, value: 1200 });
		return () => { for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); };
	} });
	await f.render(<NotebookApp />);
	const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
	await settle();
	const announce = async (at?: number, question?: string) => {
		window.notebookCheck = at;
		if (question !== undefined) window.notebookQuestion = question || undefined;
		await act(async () => { window.dispatchEvent(new Event("notebook-question")); });
		await settle();
	};
	const pen = (type: string, x: number, y = 600) => act(async () => {
		const event = Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, pointerType: "pen", button: 0, pressure: 0.5, clientX: x, clientY: y });
		document.querySelector("canvas")!.parentElement!.dispatchEvent(event);
	});
	const down = async () => { await pen("pointerdown", 200); await pen("pointermove", 300); };
	const up = () => pen("pointerup", 300);
	const hold = () => { slow = new Promise(done => { release = done; }); return async () => { release(); await settle(); }; };
	const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
	return { ...f, added, saved, announce, down, up, hold, settle, wait };
}

test("the notebook opens once it is connected", async () => {
	const f = await open([written]);
	try {
		assert.ok(document.querySelector("img"), "the page last used is open");
		assert.equal(f.added.length, 0);
	} finally { await f.close(); }
});

test("a check opens one new page in the same chapter if older writing is on the open page", async () => {
	const f = await open([written]);
	try {
		await f.announce(asked);
		assert.deepEqual(f.added.map(p => p.chapter), ["ch_1"]);
		await f.announce(asked);
		assert.equal(f.added.length, 1, "once per check");
	} finally { await f.close(); }
});

test("a check that was open before, and writing done for it, keep their page", async () => {
	const f = await open([{ ...written, updatedAt: "2026-12-28T10:05:00Z" }], asked);
	try { assert.equal(f.added.length, 0); }
	finally { await f.close(); }
});

test("the app's question card steps aside while Contents or the menu is open", async () => {
	const f = await open([written]);
	const aside = () => document.documentElement.hasAttribute("data-aside");
	const press = (label: string) => act(async () => { document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(); });
	try {
		assert.equal(aside(), false);
		await press("More");
		assert.equal(aside(), true);
		await press("More");
		assert.equal(aside(), false);
		await press("Contents");
		assert.equal(aside(), true);
	} finally { await f.close(); }
});

const sheet = { id: "pg_sheet001", kind: "ink", hasContent: true, version: 1, sentVersion: 0, sheet: true, updatedAt: "2026-12-28T09:00:00Z", chapter: written.chapter, number: 1 };

test("a stroke belongs to the question that was open when the pen came down", async () => {
	const f = await open([sheet], undefined, "q1");
	try {
		await f.down();
		await f.announce(asked, "check");
		assert.equal(f.added.length, 0, "the page never turns under the pen");
		await f.up();
		await f.settle();
		assert.equal(f.added.length, 1);
		await f.down();
		await f.up();
		await f.wait(900);
		assert.deepEqual(f.saved.map(p => [p.pageId, p.question]), [[sheet.id, "q1"], [f.added[0]!.pageId, "check"]]);
	} finally { await f.close(); }
});

test("until the check's page is open, writing on the old page stays with what came before", async () => {
	const f = await open([sheet], undefined, "q1");
	try {
		const release = f.hold();
		// The tutor works for a moment, then the check is there. Its page takes a while to be created.
		await f.announce(undefined, "");
		await f.announce(asked, "check");
		await f.down();
		await release();
		assert.equal(document.querySelectorAll("canvas").length > 0, true);
		await f.up();
		await f.wait(900);
		await f.down();
		await f.up();
		await f.wait(900);
		assert.deepEqual(f.saved.map(p => [p.pageId, p.question]), [[sheet.id, ""], [f.added[0]!.pageId, "check"]]);
	} finally { await f.close(); }
});
