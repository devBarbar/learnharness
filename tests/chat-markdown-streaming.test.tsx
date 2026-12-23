import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import { DEFAULT_THEME, type LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { newAnswerResult } from "../src/core/native-messages.ts";
import { buildAnswer, questionDataFromCall } from "../src/core/question-core.ts";

async function withTranscript(messages: LhMessage[], inspect: (document: Document, frame: (type: string, message: LhMessage) => Promise<void>) => Promise<void>) {
	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
	const frame = async (type: string, message: LhMessage) => {
		await act(async () => {
			writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, message })}\n\n`));
		});
	};
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <AppearanceProvider initialTheme={DEFAULT_THEME} initialAppearance={{ expandByDefault: { agentThinking: true } }}>
			<Chat chatId="one" title="Markdown fixture" initialMessages={messages} initiallyInFlight />
		</AppearanceProvider>, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const saved = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]]
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async input => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: true });
				if (url === "/api/chats/one/stream") return new Response(stream);
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const { document } = fixture;
		await inspect(document, frame);
	} finally {
		await fixture?.close();
		// The fixture unmount detaches the consume; unblock the synthetic reader.
		try { writer.close(); } catch { /* already cancelled by the reader */ }
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

test("the real transcript repairs only the arriving Markdown part, and finishes it before the turn settles", async () => {
	const previous: LhMessage = { ...fauxAssistantMessage("before **literal"), id: "previous" };
	const messages = [previous];
	await withTranscript(messages, async (document, frame) => {
		const source = () => sourceElements(document, "active");
		const partial = { ...fauxAssistantMessage("a **bold"), id: "active" };
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");
		await frame("message_start", partial);
		assert.equal(source()[0]?.querySelector("strong")?.textContent, "bold");
		assert.equal(readSourceText(sourceElements(document, "previous")).text, "before **literal");

		// Provider-native reasoning may follow prose, but the transcript puts it above prose.
		const thinking = { ...partial, content: [...partial.content, { type: "thinking" as const, thinking: "One more thought" }] };
		await frame("message_update", thinking);
		assert.equal(readSourceText(source()).text, "a **bold", "the preceding prose is already complete");
		assert.match(document.body.textContent ?? "", /Thinking\.\.\./);

		const output = { ...thinking, stopReason: "toolUse" as const, content: [...thinking.content, fauxToolCall("send_to_user", { message: "next **emphasis" }, { id: "send" })] };
		await frame("message_update", output);
		assert.equal(source()[0]?.querySelector("strong"), null);
		assert.equal(source()[1]?.querySelector("strong")?.textContent, "emphasis");
		await frame("message_end", output);
		// No [DONE] or canonical GET yet: this is the same native-source wrapper.
		assert.equal(source()[1]?.querySelector("strong"), null);
		assert.equal(readSourceText(source()).text, "a **bold\nnext **emphasis");
	});
});

test("expanded reasoning stays hidden for a live or saved checkpoint until submission", async () => {
	const args = { type: "check" as const, nodeId: "rates", checkpoint: "start" as const, question: "Compare rates", correctAnswer: "Answer key" };
	const trace = (thinking: string) => ({ type: "thinking" as const, thinking });
	const pose = { ...fauxAssistantMessage([trace("Private solution"), fauxToolCall("explain", args, { id: "check" })], { stopReason: "toolUse" }), id: "pose" };
	const earlier = { ...fauxAssistantMessage([trace("Earlier thought")]), id: "earlier" };
	const request = { role: "user" as const, content: "Test me", timestamp: 1, id: "request" };
	const draft = { ...fauxAssistantMessage([trace("Rejected draft")]), id: "draft" };
	const pending = [earlier, request, draft, pose];
	const hidden = (document: Document) => {
		assert.match(document.body.textContent ?? "", /Earlier thought/);
		assert.doesNotMatch(document.body.textContent ?? "", /Private solution|Rejected draft|Answer key/);
	};
	await withTranscript([earlier, request], async (document, frame) => {
		await frame("message_start", pose);
		hidden(document);
		await frame("message_end", pose);
		hidden(document);
	});
	await withTranscript(pending, async document => hidden(document));
	const q = questionDataFromCall("explain", "check", args);
	const answer = newAnswerResult(q.id, "explain", buildAnswer(q, { text: "My attempt" }));
	await withTranscript([...pending, answer], async document => {
		assert.match(document.body.textContent ?? "", /Private solution/);
	});
});
