import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mobile-tutor-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENAI_API_KEY = "offline-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { mobileSpeech } = await import("../src/server/companion/mobile-speech.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { speechKey } = await import("../src/core/speech.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const token = "n".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const post = (body: unknown, paired = true) => mobilePost(new Request(url, { method: "POST", headers: paired ? headers : {}, body: JSON.stringify(body) }));
const get = (query: string) => mobileGet(new Request(url + "?" + query, { headers }));

test("mobile model selection is authenticated, session-local and guarded against stale and busy edits", async () => {
	assert.equal((await mobileGet(new Request(url + "?view=models"))).status, 403);
	const catalog = await (await get("view=models")).json();
	assert.doesNotMatch(JSON.stringify(catalog), /offline-only|envVar|rolePins|keyPresent|baseUrl/);
	const [first, second] = catalog.models.filter((m: { provider: string }) => m.provider === "openai");
	const choice = (m: typeof first) => ({ provider: m.provider, id: m.id, thinkingLevel: m.preferredLevel });
	const create = { action: "create", title: "Test", kind: "practice", tutorModel: choice(first) };
	const original = stores.settingsStore.readSettings();
	assert.equal((await post({ ...create, tutorModel: { ...choice(first), provider: "unknown" } })).status, 409);
	assert.equal(stores.chatStore.listChats().length, 0);
	const { id } = await (await post(create)).json();
	const before = await (await get("id=" + id)).json();
	assert.deepEqual(before.tutorModel, choice(first));
	const edit = { id, action: "set-tutor-model", tutorModel: choice(second), modelVersion: before.modelVersion };
	assert.equal((await post(edit, false)).status, 403);
	assert.equal((await post({ ...edit, tutorModel: { ...choice(second), thinkingLevel: "invalid" } })).status, 400);
	assert.ok(beginTurn(id));
	try { assert.equal((await post(edit)).status, 409); } finally { endTurn(id); }
	assert.equal((await post(edit)).status, 200);
	assert.equal((await post(edit)).status, 409);
	const poll = new URLSearchParams({ id, revision: before.revision, metadata: before.metadata, busy: "false", failed: "false" });
	const updated = await (await get(poll.toString())).json();
	assert.equal(updated.revision, before.revision);
	assert.deepEqual(updated.tutorModel, choice(second));
	assert.deepEqual(stores.chatStore.getChat(id)?.settings?.model, { provider: second.provider, id: second.id });
	assert.deepEqual(stores.settingsStore.readSettings(), original);
});

test("only visible tutor replies can stream speech, preserving desktop speed, voice and cache", async t => {
	const { id } = stores.chatStore.createChat("Audio");
	stores.chatStore.saveMessages(id, [newUserMessage("Private learner text"), { ...fauxAssistantMessage([fauxText("This sentence is long enough to finish the first audio chunk. The next sentence.")]), id: "reply" }]);
	const chat = stores.chatStore.getChat(id)!;
	const session = await (await get("id=" + id)).json();
	assert.equal(session.items[0].speechKey, undefined);
	const listen = { action: "listen", id, speechKey: session.items[1].speechKey };
	assert.equal((await post(listen, false)).status, 403);
	assert.equal((await post({ ...listen, speechKey: speechKey("Private learner text") })).status, 404);
	t.mock.method(stores.settingsStore, "readSettings", () => ({ version: 1, speech: { speed: 1.25, voice: "nova", instructions: "private style" } }));
	const stream = await mobileSpeech(chat, listen.speechKey, new AbortController().signal, {
		async *streamScript() { throw new Error("Plain text must not be rewritten."); },
		async synthesize(input, voice, instructions) {
			assert.equal(voice, "nova");
			assert.match(instructions, /private style/);
			assert.match(instructions, /Never translate/);
			return Buffer.from(input);
		},
	});
	const audio = await stream.text();
	const events = audio.trim().split("\n").map(line => JSON.parse(line));
	assert.deepEqual(events.map(e => e.type), ["chunk", "chunk", "done"]);
	assert.equal(events[0].speed, 1.25);
	assert.equal(Buffer.from(events[1].audio, "base64").toString(), "The next sentence.");
	assert.doesNotMatch(audio, /private style|api\/speech|offline-only/);
	assert.equal(await (await post(listen)).text(), audio);
});
