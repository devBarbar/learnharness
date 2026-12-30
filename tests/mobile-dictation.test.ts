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
