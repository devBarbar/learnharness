import { test } from "node:test";
import assert from "node:assert/strict";
import { hashCompanionToken } from "../src/server/companion/access.ts";
import { openSettingsSession, settingsResource, settingsSessionAuthorized, pluginSettingsOperation } from "../src/server/companion/settings-access.ts";
import { patchPreferences } from "../src/core/shared-preferences.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { eventsResponse } from "../src/server/events-stream.ts";
import { emit } from "../src/core/events.ts";

test("the native settings session requires an owner device, same-origin requests and an unrevoked grant", () => {
	const token = "z".repeat(43);
	const config = { enabled: true, ownerLogin: "owner", url: "https://host.ts.net:8448/companion", mobileHashes: [hashCompanionToken(token)] };
	const headers = new Headers({ "tailscale-user-login": "owner", "x-learnharness-companion": token });
	assert.equal(openSettingsSession(headers, config), undefined);
	headers.set("x-learnharness-mobile", token);
	const id = openSettingsSession(headers, config)!;
	assert.ok(id && id !== token);
	const request = (changes = {}) => new Request("http://localhost/api/settings/general", { method: "PUT", headers: {
		"tailscale-user-login": "owner", origin: "https://host.ts.net:8448", "sec-fetch-site": "same-origin", ...changes,
	} });
	assert.ok(settingsSessionAuthorized(request(), id, config));
	assert.ok(!settingsSessionAuthorized(request(), token, config));
	assert.ok(!settingsSessionAuthorized(request(), id, { ...config, mobileHashes: [] }));
	assert.ok(!settingsSessionAuthorized(request(), id, { ...config, enabled: false }));
	assert.ok(!settingsSessionAuthorized(request({ origin: "https://host.ts.net:8443" }), id, config));
	assert.ok(!settingsSessionAuthorized(request({ "sec-fetch-site": "same-site" }), id, config));
	assert.ok(!settingsSessionAuthorized(request({ "tailscale-user-login": "other" }), id, config));
});

test("settings access is restricted by method, resource and plugin operation", () => {
	for (const path of ["/", "/api/chats", "/api/stt/token", "/api/sources", "/api/companion/file", "/api/plugins/flashcards/documents/markdown"]) {
		for (const method of ["GET", "POST", "DELETE", "PUT"]) assert.equal(settingsResource(method, path), false);
	}
	assert.ok(settingsResource("GET", "/api/usage"));
	for (const method of ["POST", "PUT", "DELETE", "PATCH"]) assert.equal(settingsResource(method, "/api/usage"), false);
	for (const path of ["/usage", "/api/usage/other", "/api/chats/one", "/chat/one"]) assert.equal(settingsResource("GET", path), false);
	assert.ok(settingsResource("PUT", "/api/settings/appearance"));
	assert.ok(settingsResource("PATCH", "/api/settings/preferences"));
	assert.ok(settingsResource("POST", "/api/companion/admin/mobile"));
	assert.ok(settingsResource("DELETE", "/api/keys/OPENAI_API_KEY"));
	assert.ok(!settingsResource("GET", "/api/keys/OPENAI_API_KEY"));
	assert.ok(pluginSettingsOperation("flashcards", "save-settings"));
	assert.ok(!pluginSettingsOperation("flashcards", "delete-deck"));
	assert.ok(!pluginSettingsOperation("drawing-pad", "get-session-poses"));
});

test("legacy seeds only fill absent preferences, and edits preserve unrelated fields", () => {
	const first = patchPreferences({ version: 1, speech: { speed: 1.3, autoRead: false } },
		{ seed: true, keyboard: { find: "mod+k" }, reading: { readSize: 1.1 } })!;
	const second = patchPreferences(first, { seed: true, keyboard: {}, reading: { readSize: 1, paperStyle: "dark" } })!;
	assert.deepEqual(second.keyboard, { find: "mod+k" });
	assert.deepEqual(second.reading, { readSize: 1.1, paperStyle: "dark" });
	const changed = patchPreferences(second, { autoRead: true, reading: { showConfidence: false }, keyboard: {} })!;
	assert.deepEqual(changed.speech, { speed: 1.3, autoRead: true });
	assert.deepEqual(changed.reading, { ...second.reading, showConfidence: false });
	assert.deepEqual(patchPreferences(changed, { seed: true, keyboard: first.keyboard })?.keyboard, {});
	assert.deepEqual(sanitizeUserSettings(changed), changed);
	for (const bad of [{ reading: { readSize: 10 } }, { keyboard: { bogus: 3 } }, { autoRead: 1 }, { agent: {} }]) assert.equal(patchPreferences(first, bad), null);
	assert.deepEqual(sanitizeUserSettings({ version: 1, reading: true, keyboard: { find: 3 } }), { version: 1 });
});

test("settings event streams deliver changes without unrelated lesson content", async () => {
	const reader = eventsResponse(true).body!.getReader();
	try {
		emit("record-changed", { chatId: "private" });
		emit("settings-changed", { resource: "record" });
		assert.equal(new TextDecoder().decode((await reader.read()).value), 'event: settings-changed\ndata: {"resource":"record"}\n\n');
	} finally { await reader.cancel(); }
});
