import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mobile-folders-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { GET } = await import("../app/api/chats/[id]/route.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const token = "n".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const post = (body: unknown, auth = true) => mobilePost(new Request(url, { method: "POST", headers: auth ? headers : {}, body: JSON.stringify(body) }));
const get = (query = "") => mobileGet(new Request(url + "?" + query, { headers }));

test("nested desktop folders, practice, mobile edits and conditional refresh share one store", async () => {
	const chat = stores.chatStore.createChat("Original", "practice");
	const id = chat.id;
	const desktop = async () => (await GET(new Request("http://localhost/?view=organization"), { params: Promise.resolve({ id }) })).json();
	const before = await (await get("id=" + id)).json();
	const poll = new URLSearchParams({ id, revision: before.revision, metadata: before.metadata, busy: "false", failed: "false" }).toString();
	assert.equal((await get(poll)).status, 204);
	const rename = { action: "rename-session", id, previous: "Original", name: "  Graphs  " };
	assert.equal((await post(rename, false)).status, 403);
	assert.equal((await post({ ...rename, name: "   " })).status, 400);
	assert.equal((await post(rename)).status, 200);
	assert.equal((await post(rename)).status, 409);
	assert.equal((await desktop()).title, "Graphs");
	const renamed = await (await get(poll)).json();
	assert.equal(renamed.revision, before.revision);
	assert.equal(renamed.title, "Graphs");
	const parentId = sourceDirectory.change({ action: "create-folder", parentId: null, name: "Math" }).createdFolderId;
	const child = (await (await post({ action: "create-folder", parentId, name: "Discrete" })).json()).createdFolderId;
	assert.ok(child);
	const move = { action: "move-session", id, previous: null, parentId: child };
	assert.equal((await post(move)).status, 200);
	assert.equal((await post({ ...move, parentId })).status, 409);
	const selected = await desktop();
	assert.equal(selected.folderId, child);
	const folder = selected.folders.find((f: { id: string }) => f.id === child);
	assert.equal(folder.path, "Math › Discrete");
	const moved = await (await get(poll.replace(before.metadata, renamed.metadata))).json();
	assert.deepEqual(moved.folder, folder);
	assert.equal(moved.revision, before.revision);
	assert.equal((await post({ action: "rename-folder", id: parentId, previous: "Math", name: "Mathematics" })).status, 200);
	const library = await (await get()).json();
	assert.equal(library.lessons[0].folderId, child);
	assert.equal(library.folders[1].path, "Mathematics › Discrete");
	assert.equal(library.folders[1].accent, folder.accent);
	assert.equal((await post({ ...move, previous: child, parentId: null })).status, 200);
	assert.equal((await desktop()).folderId, null);
	assert.equal(stores.chatStore.getChat(id)?.updatedAt, chat.updatedAt);
});

test("mobile cannot mutate file sources or delete folders and never receives private import paths", async () => {
	const filePath = "Private/secret.pdf";
	sourceDirectory.registerImport(filePath);
	const org = stores.sourceOrganizationStore.read();
	const folder = org.folders.find(f => f.importPath === "Private")!;
	const id = Object.keys(org.placements).find(key => key.startsWith("src_"))!;
	assert.ok(folder && id);
	const result = await (await get()).json();
	assert.doesNotMatch(JSON.stringify(result), /secret.pdf|importPath|filePath|src_/);
	assert.equal((await post({ action: "move-session", id, previous: folder.id, parentId: null })).status, 404);
	assert.equal((await post({ action: "delete-folder", id: folder.id })).status, 404);
	assert.deepEqual(stores.sourceOrganizationStore.read(), org);
});

test("a saved Antigravity verification warning offers retry without narration or a read-time rewrite", async () => {
	const { fauxAssistantMessage } = await import("@earendil-works/pi-ai");
	const { newUserMessage } = await import("../src/core/native-messages.ts");
	const { mobileInput } = await import("../src/server/companion/mobile-session.ts");
	const { id } = stores.chatStore.createChat("Account verification");
	const prompt = newUserMessage("Please explain");
	const warning = { ...fauxAssistantMessage("\n⚠ Verification Required\n"), id: "verification", provider: "antigravity", api: "antigravity-acp" };
	const file = path.join(root, "chats", id + ".json");
	const record = stores.chatStore.getChat(id)!;
	const reference = { sessionId: "private", messageCount: 2, fingerprint: "a".repeat(64) };
	const original = JSON.stringify({ ...record, messages: [prompt, warning], antigravityResume: reference });
	fs.writeFileSync(file, original);
	const lesson = await (await get("id=" + id)).json();
	assert.equal(lesson.failureReason, "antigravity-verification");
	assert.equal(lesson.failed, true);
	assert.equal(lesson.canRetry, true);
	assert.deepEqual(lesson.items, [{ role: "user", text: "Please explain" }]);
	const chat = stores.chatStore.getChat(id)!;
	assert.equal(chat.antigravityResume, undefined);
	assert.deepEqual(mobileInput(chat, { action: "retry", revision: lesson.revision }), { type: "retry" });
	assert.equal(fs.readFileSync(file, "utf8"), original);
	const desktop = await (await GET(new Request("http://localhost/"), { params: Promise.resolve({ id }) })).json();
	assert.equal(desktop.messages.at(-1).stopReason, "error");
	assert.match(desktop.messages.at(-1).errorMessage, /Antigravity.*verif/i);
	assert.doesNotMatch(JSON.stringify(desktop), /⚠ Verification Required/);

	for (const real of [{ ...warning, provider: "other" }, { ...warning, usage: { ...warning.usage, totalTokens: 10, output: 5 } }]) {
		stores.chatStore.saveMessages(id, [prompt, real]);
		const normal = await (await get("id=" + id)).json();
		assert.equal(normal.failed, false);
		assert.ok(normal.items.at(-1).speechKey);
	}
});

test("mobile polling reports a saved tutor failure and clears it on retry or recovery", async () => {
	const { fauxAssistantMessage } = await import("@earendil-works/pi-ai");
	const { newUserMessage } = await import("../src/core/native-messages.ts");
	const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
	const { id } = stores.chatStore.createChat("Extreme ownership");
	const prompt = newUserMessage("Ich würde gerne über das Buch lernen");
	const failure = { ...fauxAssistantMessage([], { stopReason: "error" }), id: "failed",
		provider: "claude-code", errorMessage: "not signed in" };
	stores.chatStore.saveMessages(id, [prompt, failure]);
	const read = async () => (await get("id=" + id)).json();
	const lesson = await read();
	const poll = new URLSearchParams({ id, revision: lesson.revision, busy: "false", failed: "false" });
	const changed = await get(poll.toString());
	assert.equal(changed.status, 200);
	assert.equal(lesson.failed, true);
	assert.equal(lesson.failureReason, "claude-sign-in");
	poll.set("failed", "true");
	assert.equal((await get(poll.toString())).status, 204);

	assert.ok(beginTurn(id));
	try {
		const retry = await read();
		assert.equal(retry.failed, false);
		assert.equal(retry.failureReason, undefined);
	} finally { endTurn(id); }

	stores.chatStore.saveMessages(id, [prompt, { ...failure, errorMessage: "private provider diagnostics" }]);
	const other = await read();
	assert.equal(other.failed, true);
	assert.equal(other.failureReason, undefined);
	assert.doesNotMatch(JSON.stringify(other), /private provider diagnostics/);

	stores.chatStore.saveMessages(id, [prompt, failure, { ...fauxAssistantMessage("Ready"), id: "success" }]);
	const recovered = await read();
	assert.equal(recovered.failed, false);
	assert.equal(recovered.failureReason, undefined);
});
