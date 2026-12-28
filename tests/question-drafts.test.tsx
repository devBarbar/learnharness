/** What is typed into a question outlives the page until its answer is saved. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AnsweredCard } from "../components/answered-card.tsx";
import { QuestionDock, type QuestionDockProps } from "../components/question-dock.tsx";
import { forgetAnswered, loadDraft, saveDraft, unsentText, type StoredDraft } from "../components/question-drafts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { QuestionAnswerData } from "../src/core/question-core.ts";
import { memoryStorage } from "./helpers/memory-storage.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(dom.window.HTMLElement.prototype, { scrollIntoView() {}, attachEvent() {}, detachEvent() {} });

const chat = "chat_a";
const quiz = { question: "Which planet?", options: ["Mercury", "Venus", "Earth", "Mars"].map(label => ({ label, value: label.toLowerCase() })), correctAnswer: "venus", explanation: "Because." };
const why = { question: "Why?", correctAnswer: "Because.", type: "check" as const, nodeId: "a", explanation: "", options: [] };
const draft = (extra: Partial<StoredDraft> = {}): StoredDraft => ({ values: [], otherSelected: false, dontKnow: false, thinking: "", other: "", text: "", ...extra });

let restore: () => void, root: Root | undefined, host: HTMLElement, sent: QuestionAnswerData | undefined;
beforeEach(() => { restore = memoryStorage(); sent = undefined; });
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; host?.remove(); restore(); });

async function mount(call: string, props: Partial<QuestionDockProps> = {}) {
	await act(async () => root?.unmount());
	host?.remove();
	host = document.createElement("div"); document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<QuestionDock toolName="quiz" toolCallId={call} input={quiz} expanded onExpand={() => {}} onSubmit={answer => { sent = answer; }}
		dictationClaim={false} stored={{ load: () => loadDraft(chat, call), save: value => saveDraft(chat, call, value) }} {...props} />));
}
const option = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("[data-kbdrow]")].find(b => b.textContent!.includes(name))!;
const click = (b: HTMLElement) => act(async () => b.click());
const slider = () => host.querySelector<HTMLInputElement>('[data-testid="confidence-slider"]')!;
const field = () => host.querySelector<HTMLElement>("form [data-file-path-input]")!;
const type = (text: string) => act(async () => { field().textContent = text; field().dispatchEvent(new window.Event("input", { bubbles: true })); });
const key = (name: string, target: HTMLElement = document.body) => act(async () => {
	target.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: name }));
});
const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });

test("confidence starts unset, sends nothing untouched, and the keyboard sets it", async () => {
	await mount("q1");
	assert.equal(slider().getAttribute("aria-valuetext"), "Not set");
	assert.match(host.querySelector('[data-testid="confidence-value"]')!.textContent!, /Not set/);
	await click(option("Venus"));
	await submit();
	assert.equal(sent!.correct, true);
	assert.equal("confidence" in sent!, false);

	await mount("q2");
	await key("ArrowRight");
	assert.equal(slider().getAttribute("aria-valuetext"), "50 percent");
	await key("ArrowRight");
	await click(option("Venus"));
	await submit();
	assert.equal(sent!.confidence, 70);
});

test("a click in the middle of an unset scale counts, and a written answer steps with the arrows", async () => {
	await mount("q1");
	// React was imported before linkedom, so its older path wants a focused input.
	await act(async () => { slider().dispatchEvent(new window.Event("focusin", { bubbles: true })); slider().dispatchEvent(new window.Event("click", { bubbles: true })); });
	assert.equal(slider().getAttribute("aria-valuetext"), "50 percent");

	await mount("e1", { toolName: "explain", input: why });
	await key("ArrowRight", slider());
	await key("ArrowLeft", slider());
	assert.equal(slider().getAttribute("aria-valuetext"), "30 percent");
});

test("a draft comes back after a reload, with its options by value in another order", async () => {
	await mount("q1");
	assert.equal(loadDraft(chat, "q1"), undefined, "opening a question writes nothing");
	await click(option("Mars"));
	await type("Red, so maybe iron");
	await key("ArrowRight");
	// The same draft under calls that shuffle differently
	for (const call of ["q1", "q2", "q3", "q4"]) {
		await mount(call, { stored: { load: () => loadDraft(chat, "q1"), save() {} } });
		assert.equal(option("Mars").getAttribute("aria-checked"), "true", call);
		assert.equal(host.querySelectorAll('[aria-checked="true"]').length, 1);
		assert.equal(field().textContent, "Red, so maybe iron");
		assert.equal(slider().getAttribute("aria-valuetext"), "50 percent");
	}
	await submit();
	assert.equal(sent!.thinking, "Red, so maybe iron");
	assert.ok(loadDraft(chat, "q1"), "kept until the answer is saved");
});

test("without a draft here, the text the server kept fills the right field", async () => {
	await mount("q1", { stored: { load: () => "Started on the iPad", save() {} } });
	assert.equal(field().textContent, "Started on the iPad");
	await mount("e1", { toolName: "explain", input: why, stored: { load: () => "Started on the iPad", save() {} } });
	assert.equal(field().textContent, "Started on the iPad");
	await submit();
	assert.equal(sent!.text, "Started on the iPad");
});

test("“I don’t know” sends what was typed as thinking", async () => {
	await mount("q1");
	await type("Venus or Mercury");
	await click(option("I don't know"));
	assert.equal(field().textContent, "Venus or Mercury");
	await submit();
	assert.equal(sent!.dontKnow, true);
	assert.equal(sent!.thinking, "Venus or Mercury");
});

const ask = (id: string) => ({ id: "m" + id, role: "assistant", timestamp: 1, stopReason: "toolUse", content: [{ type: "toolCall", id, name: "quiz", arguments: quiz }] }) as unknown as LhMessage;
const result = (id: string, details: object) => ({ id: "r" + id, role: "toolResult", toolCallId: id, toolName: "quiz", isError: false, timestamp: 1, content: [], details }) as unknown as LhMessage;

test("a draft goes once its question is answered, and a question set aside keeps it until it returns", () => {
	saveDraft(chat, "q1", draft({ thinking: "Half" }));
	saveDraft("chat_b", "q1", draft({ thinking: "Elsewhere" }));
	const aside = [ask("q1"), result("q1", { dismissed: true, setAside: true, thinking: "Half" })];
	for (const record of [[ask("q1")], aside, [...aside, ask("q2")]]) forgetAnswered(chat, record);
	assert.equal(loadDraft(chat, "q1")?.thinking, "Half");
	forgetAnswered(chat, [...aside, ask("q2"), result("q2", { kind: "quiz", answers: [] })]);
	assert.equal(loadDraft(chat, "q1"), undefined);
	assert.equal(loadDraft("chat_b", "q1")?.thinking, "Elsewhere");
});

test("no draft is dropped for newer ones, and typing works without storage", async () => {
	for (let i = 0; i < 60; i++) saveDraft(chat, "q" + i, draft({ text: "Text " + i }));
	assert.equal(loadDraft(chat, "q0")?.text, "Text 0");
	assert.equal(loadDraft(chat, "q59")?.text, "Text 59");
	saveDraft(chat, "long", draft({ other: "Other", thinking: "ü".repeat(40_000) }));
	const text = unsentText(chat, "long")!;
	assert.ok(text.startsWith("Other\n\nü") && new TextEncoder().encode(JSON.stringify({ draft: text })).length < 40_000);
	Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
	await mount("q1");
	await type("Still here");
	assert.equal(field().textContent, "Still here");
	assert.equal(unsentText(chat, "q1"), undefined);
});

test("a question set aside shows its text and pages, a skipped one stays as it was", () => {
	const base = { kind: "quiz", questionText: "Which planet?", answers: [], dismissed: true, answeredAt: "2026-01-01T00:00:00Z" } as unknown as QuestionAnswerData;
	const page = { pageId: "pg_abcdefgh", file: "pg_abcdefgh-v1.png", kind: "ink", mimeType: "image/png", version: 1, pageNumber: 1 };
	const html = renderToStaticMarkup(<AnsweredCard chatId={chat} answer={{ ...base, setAside: true, thinking: "Half a thought", notebook: [page] } as unknown as QuestionAnswerData} />);
	for (const text of ["Set aside for a check", "Which planet?", "Half a thought"]) assert.ok(html.includes(text), text);
	assert.match(html, /1 notebook page kept with this question/);
	assert.doesNotMatch(html, /skipped/);
	assert.match(renderToStaticMarkup(<AnsweredCard answer={base} />), /skipped/);
});

test("“I don’t know” shows on a written answer too, with its text", () => {
	const html = renderToStaticMarkup(<AnsweredCard answer={{ kind: "explain", questionText: "Why?", answers: [], dontKnow: true, text: "Maybe heat", answeredAt: "2026-01-01T00:00:00Z" } as unknown as QuestionAnswerData} />);
	assert.match(html, /didn(&#x27;|')t know/);
	assert.match(html, /Maybe heat/);
	assert.doesNotMatch(html, /confidence-rail/);
});
