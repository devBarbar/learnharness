import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { SessionLanguageSwitch, useSessionLanguage } from "../components/session-language.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";

let restore: (() => Promise<void>) | undefined;
afterEach(async () => { await restore?.(); restore = undefined; });

async function fixture(engine: string | null = "deepgram") {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const state = { language: "en" as string, saves: [] as object[], refuse: false, gate: undefined as Promise<void> | undefined };
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React, window: dom.window, document: dom.document, CustomEvent: dom.window.CustomEvent, navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/settings") return Response.json({ settings: { version: 1 }, dictationEngine: engine });
			assert.equal(url, "/api/chats/one/dictation-language");
			if (init?.method !== "PUT") return Response.json({ language: state.language });
			const body = JSON.parse(String(init.body)) as { language: string; recording?: boolean };
			await state.gate;
			state.saves.push(body);
			if (state.refuse) return Response.json({}, { status: 500 });
			if (!body.recording) state.language = body.language;
			return Response.json({ language: body.language });
		},
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	let announce: ((type: string, data: string) => void) | undefined;
	let spoken!: ReturnType<typeof useSessionLanguage>;
	function Harness() { spoken = useSessionLanguage("one"); return <SessionLanguageSwitch spoken={spoken} />; }
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	const connect = () => ({ close() {}, onOpen() {}, onEvent(...args: unknown[]) { announce = args.at(-1) as typeof announce; } });
	await act(async () => { root.render(<InteractionLayersProvider><ServerEventsProvider connect={connect}><Harness /></ServerEventsProvider></InteractionLayersProvider>); });
	await act(async () => { notifySettingsSaved("dictation"); });
	restore = async () => {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
		}
	};
	const button = () => document.querySelector<HTMLButtonElement>('[data-testid="session-language"]');
	return { state, button, get spoken() { return spoken; }, tap: () => act(async () => { button()!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); }) };
}

test("a tap changes the session's language, and recording uses what the switch shows", async () => {
	const f = await fixture();
	assert.equal(f.button()!.textContent, "EN");
	await f.tap();
	assert.equal(f.button()!.textContent, "DE");
	assert.deepEqual(f.state.saves, [{ language: "de" }]);
	let used: unknown;
	await act(async () => { used = await f.spoken.forRecording(); });
	assert.equal(used, "de");
	assert.deepEqual(f.state.saves.at(-1), { language: "de", recording: true });
});

test("two quick taps are saved in order and the microphone waits for them", async () => {
	const f = await fixture();
	let open!: () => void;
	f.state.gate = new Promise(resolve => { open = resolve; });
	await f.tap(); await f.tap(); await f.tap();
	assert.equal(f.button()!.textContent, "DE");
	let used: unknown;
	const recording = act(async () => { used = await f.spoken.forRecording(); });
	open();
	await recording;
	assert.equal(used, "de");
	assert.deepEqual(f.state.saves.slice(0, 3), [{ language: "de" }, { language: "en" }, { language: "de" }]);
});

test("a refused change goes back and says so", async () => {
	const f = await fixture();
	f.state.refuse = true;
	await f.tap();
	assert.equal(f.button()!.textContent, "EN");
	assert.match(f.spoken.error!, /Could not save/);
});

test("engines that find the language themselves show no switch", async () => {
	assert.equal((await fixture("parakeet")).button(), null);
	await restore!(); restore = undefined;
	assert.equal((await fixture(null)).button(), null);
	await restore!(); restore = undefined;
	assert.ok((await fixture("openai")).button());
});
