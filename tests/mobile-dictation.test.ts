import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mobile-dictation-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.DEEPGRAM_API_KEY = "dg-private-key";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; process.env.DEEPGRAM_API_KEY = "dg-private-key"; });
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const token = "d".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const dictate = (paired = true) => mobilePost(new Request(url, { method: "POST", headers: paired ? headers : {}, body: JSON.stringify({ action: "dictate" }) }));
const settings = (dictation: object) => fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ version: 1, dictation }));

test("a paired device gets a short-lived token for the chosen language, never the key", async () => {
	settings({ language: "multi" });
	let asked = 0;
	globalThis.fetch = (async (target: string, init: RequestInit) => {
		asked++;
		assert.equal(target, "https://api.deepgram.com/v1/auth/grant");
		assert.deepEqual(JSON.parse(String(init.body)), { ttl_seconds: 300 });
		return Response.json({ access_token: "short-lived" });
	}) as typeof fetch;
	assert.equal((await dictate(false)).status, 403);
	assert.equal(asked, 0);
	const response = await dictate();
	assert.equal(response.headers.get("cache-control"), "no-store");
	const grant = await response.json();
	assert.deepEqual(Object.keys(grant).sort(), ["token", "url"]);
	assert.equal(grant.token, "short-lived");
	const listen = new URL(grant.url);
	assert.equal(listen.origin + listen.pathname, "wss://api.deepgram.com/v1/listen");
	assert.deepEqual(["language", "encoding", "sample_rate", "channels"].map(name => listen.searchParams.get(name)), ["multi", "linear16", "16000", "1"]);
	assert.doesNotMatch(JSON.stringify(grant), /dg-private-key/);
});

test("without Deepgram as the chosen engine no token is asked for and the lesson says so", async () => {
	globalThis.fetch = (async () => { throw new Error("must not be called"); }) as typeof fetch;
	const { id } = stores.chatStore.createChat("Dictation");
	const lesson = async (previous?: Record<string, string>) => mobileGet(new Request(url + "?" + new URLSearchParams({ id, ...previous }), { headers }));
	settings({ engine: "deepgram" });
	const live = await (await lesson()).json();
	assert.equal(live.liveDictation, true);
	const seen = { revision: live.revision, metadata: live.metadata, busy: "false", failed: "false" };
	assert.equal((await lesson(seen)).status, 204);
	settings({ engine: "parakeet" });
	// An open lesson learns about it although nothing else changed.
	const changed = await lesson(seen);
	assert.equal(changed.status, 200);
	assert.equal((await changed.json()).liveDictation, false);
	assert.equal((await dictate()).status, 409);
	settings({ engine: "not-an-engine" });
	assert.equal((await dictate()).status, 409);
	settings({});
	delete process.env.DEEPGRAM_API_KEY;
	assert.equal((await dictate()).status, 409);
});

test("a refused key reaches the device as a message it can show", async () => {
	settings({ engine: "deepgram" });
	globalThis.fetch = (async () => new Response("{}", { status: 403 })) as typeof fetch;
	const response = await dictate();
	assert.equal(response.status, 502);
	assert.match((await response.json()).error, /Member role/);
});

const act = async (body: object) => mobilePost(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }));
const spokenIn = async (body: object) => {
	const response = await act({ action: "dictate", ...body });
	assert.equal(response.status, 200);
	return new URL((await response.json()).url).searchParams.get("language");
};
const shown = async (id: string) => (await (await mobileGet(new Request(url + "?" + new URLSearchParams({ id }), { headers }))).json()).dictationLanguage;
const grants = () => { globalThis.fetch = (async () => Response.json({ access_token: "short-lived" })) as typeof fetch; };

test("each session keeps its own dictation language and a new one starts with the last pick", async () => {
	settings({ engine: "deepgram", language: "multi" });
	grants();
	const german = stores.chatStore.createChat("Stetigkeit").id;
	const english = stores.chatStore.createChat("Entropy").id;
	// Nobody picked one yet: Settings decide, as before.
	assert.equal(await shown(german), "multi");
	assert.equal(await spokenIn({ id: german }), "multi");
	assert.equal(stores.chatStore.getChat(german)!.spokenLanguage, undefined, "Multilingual is not a session's own language");

	const before = stores.chatStore.getChat(german)!;
	assert.equal((await act({ action: "set-dictation-language", id: german, language: "de" })).status, 200);
	assert.equal(stores.chatStore.getChat(german)!.updatedAt, before.updatedAt, "picking a language is no activity");
	assert.equal(await shown(english), "de", "an untouched session starts with the last pick");
	assert.equal((await act({ action: "set-dictation-language", id: english, language: "en" })).status, 200);
	assert.equal(await spokenIn({ id: german }), "de");
	assert.equal(await spokenIn({ id: english }), "en");
	assert.equal(await shown(stores.chatStore.createChat("Next").id), "en");
	// Settings keep their own language for places without a session, and for an app from before.
	assert.equal(await spokenIn({}), "multi");
	assert.equal(stores.settingsStore.readSettings()?.dictation?.language, "multi");
});

test("the first recording settles the language that was on the screen", async () => {
	settings({ engine: "deepgram" });
	grants();
	const first = stores.chatStore.createChat("First").id;
	const second = stores.chatStore.createChat("Second").id;
	await act({ action: "set-dictation-language", id: second, language: "de" });
	assert.equal(await spokenIn({ id: first, language: "de" }), "de");
	await act({ action: "set-dictation-language", id: second, language: "en" });
	assert.equal(await shown(first), "de", "a pick elsewhere doesn't change a session that was dictated in");
	// The microphone right after a tap may arrive before the tap itself. It uses what was shown and changes nothing.
	assert.equal(await spokenIn({ id: first, language: "en" }), "en");
	assert.equal(await shown(first), "de");
});

test("an open lesson learns about a language picked on another device, and wrong requests are refused", async () => {
	settings({ engine: "deepgram" });
	grants();
	const { id } = stores.chatStore.createChat("Open");
	const live = await (await mobileGet(new Request(url + "?" + new URLSearchParams({ id }), { headers }))).json();
	const poll = () => mobileGet(new Request(url + "?" + new URLSearchParams({ id, revision: live.revision, metadata: live.metadata, busy: "false", failed: "false" }), { headers }));
	assert.equal((await poll()).status, 204);
	await act({ action: "set-dictation-language", id, language: "de" });
	const changed = await poll();
	assert.equal(changed.status, 200);
	assert.equal((await changed.json()).revision, live.revision, "an open question stays answerable");
	for (const language of ["multi", "xx", null, 3]) assert.equal((await act({ action: "set-dictation-language", id, language })).status, 400);
	assert.equal((await act({ action: "set-dictation-language", id: "missing", language: "de" })).status, 404);
	assert.equal((await act({ action: "dictate", id: "missing" })).status, 404);
	assert.equal((await act({ action: "dictate", id, language: "xx&model=other" })).status, 400);
	assert.equal(await shown(id), "de");
});

test("the desktop reads and picks the same language", async () => {
	settings({ engine: "deepgram", language: "en-GB" });
	const route = await import("../app/api/chats/[id]/dictation-language/route.ts");
	const { id } = stores.chatStore.createChat("Desktop");
	const at = (chat: string) => ({ params: Promise.resolve({ id: chat }) });
	const get = async () => (await (await route.GET(new Request("http://localhost/"), at(id))).json()).language;
	const put = (body: object, chat = id) => route.PUT(new Request("http://localhost/", { method: "PUT", body: JSON.stringify(body) }), at(chat));
	assert.equal(await get(), "en-GB");
	assert.equal((await put({ language: "de", recording: true })).status, 200);
	assert.equal(await get(), "de");
	assert.equal(stores.settingsStore.readSettings()?.spokenLanguage, undefined, "recording is no pick");
	assert.equal((await put({ language: "en" })).status, 200);
	assert.equal(await get(), "en");
	assert.equal(await shown(id), "en");
	assert.equal((await put({ language: "pl" })).status, 400);
	assert.equal((await put({ language: "de" }, "missing")).status, 404);
	// A damaged value is dropped instead of reaching Deepgram's address.
	fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ version: 1, spokenLanguage: "xx" }));
	assert.equal(await shown(stores.chatStore.createChat("Damaged").id), "en");
});
