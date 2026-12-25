import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lh-lesson-")));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { POST: desktop } = await import("../app/api/chats/route.ts");
const { POST: settings } = await import("../app/api/lesson-sources/route.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { lessonSourcePrompt } = await import("../src/agent/lesson-source-prompt.ts");
const token = "n".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const req = (body: object, paired = true) => new Request(url, { method: "POST", headers: paired ? headers : {}, body: JSON.stringify(body) });
const post = (body: object) => mobilePost(req(body));
const directory = { path: path.join(root, "Discrete"), directory: true };
fs.mkdirSync(directory.path);
const file = { path: path.join(directory.path, "Rélations.md"), directory: false };
fs.writeFileSync(file.path, "transitive");
const create = { action: "create", title: "Graph theory", kind: "teach" };
const folderId = sourceDirectory.change({ action: "create-folder", name: "Math", parentId: null }).createdFolderId!;
const get = { action: "folder-sources", folderId };
const save = { action: "save-folder-sources", folderId };

test("folder preview and creation with no sources never require Windows drive enumeration", async () => {
	const old = process.env.SystemRoot;
	try {
		process.env.SystemRoot = path.join(root, "no-powershell");
		if (process.platform === "win32") {
			const failed = await post({ action: "browse-sources" });
			assert.equal(failed.status, 503);
			assert.match((await failed.json()).error, /PowerShell/);
		}
		const initial = await (await post(get)).json();
		assert.deepEqual(initial.sources, []);
		const response = await post({ ...create, folderId, sourceRevision: initial.revision, sources: [] });
		assert.equal(response.status, 200);
		const { id } = await response.json();
		assert.equal(stores.sourceOrganizationStore.read().placements[id]?.folderId, folderId);
	} finally {
		if (old === undefined) delete process.env.SystemRoot;
		else process.env.SystemRoot = old;
	}
});

test("desktop defaults seed mobile practice and lessons, scoped to one folder and frozen across moves", async () => {
	const initial = await (await post(get)).json();
	const response = await settings(req({ ...save, revision: initial.revision, sources: [file, directory, file] }));
	assert.equal(response.status, 200);
	const saved = await response.json();
	assert.deepEqual(saved.sources, [file, directory]);
	const conflict = [directory, { ...directory, directory: false }];
	for (const request of [{ ...create, folderId, sourceRevision: saved.revision }, { ...save, revision: saved.revision }]) {
		const response = await post({ ...request, sources: conflict });
		assert.equal(response.status, 409);
		assert.deepEqual((await response.json()).invalid, [directory.path]);
	}
	assert.equal((await post({ ...save, revision: initial.revision, sources: [] })).status, 409);
	sourceDirectory.change({ action: "rename-folder", id: folderId, name: "Discrete maths" });
	assert.deepEqual(await (await post(get)).json(), saved);
	const { id } = await (await post({ ...create, kind: "practice", folderId })).json();
	const chat = stores.chatStore.getChat(id)!;
	assert.deepEqual(chat.lessonSources, saved.sources);
	assert.equal("lessonSources" in stores.chatStore.listChats()[0]!, false);
	assert.equal(chat.kind, "practice");
	assert.equal(chat.title, create.title);
	assert.deepEqual(chat.messages, []);
	assert.ok(lessonSourcePrompt(chat.lessonSources).includes(JSON.stringify(file.path)));
	assert.equal(lessonSourcePrompt(), "");
	const teacher = createTeacherAgent(undefined, {
		lessonSources: chat.lessonSources,
		engine: { streamFn: () => { throw new Error("Offline test"); }, model: { api: "faux", provider: "faux", id: "faux-model", contextWindow: 8192 } as never },
	});
	assert.ok(teacher.state.systemPrompt.includes(lessonSourcePrompt(saved.sources)));
	const mobile = await (await mobileGet(new Request(url + "?id=" + id, { headers }))).json();
	assert.equal(mobile.folder.id, folderId);
	assert.deepEqual(mobile.lessonSources, saved.sources);
	const override = await (await desktop(req({ title: "Skip", folderId, sourceRevision: saved.revision, sources: [] }))).json();
	assert.equal(stores.chatStore.getChat(override.id)?.lessonSources, undefined);
	const { id: other } = await (await desktop(req({ title: "Next", folderId }))).json();
	assert.deepEqual(stores.chatStore.getChat(other)?.lessonSources, saved.sources);
	const child = sourceDirectory.change({ action: "create-folder", name: "Sets", parentId: folderId }).createdFolderId!;
	const nested = await (await post({ ...create, folderId: child })).json();
	assert.equal(stores.chatStore.getChat(nested.id)?.lessonSources, undefined);
	assert.equal((await post({ ...save, revision: saved.revision, sources: [] })).status, 200);
	sourceDirectory.change({ action: "move", kind: "source", id, parentId: child });
	assert.deepEqual(stores.chatStore.getChat(id)?.lessonSources, saved.sources);
	assert.equal((await post({ ...create, folderId, sourceRevision: saved.revision, sources: [file] })).status, 409);
});

test("only paired devices browse and attach, denied paths never produce partial sessions", async () => {
	const browse = { action: "browse-sources", path: directory.path };
	for (const op of [browse, get, save, create]) assert.equal((await mobilePost(req(op, false))).status, 403);
	const secret = path.join(directory.path, ".env.local");
	fs.writeFileSync(secret, "secret-file-contents");
	const list = await (await post(browse)).json();
	assert.deepEqual(list.entries, [file]);
	assert.doesNotMatch(JSON.stringify(list), /transitive|secret-file-contents/);
	const total = stores.chatStore.listChats().length;
	for (const name of [secret, "relative.txt", path.join(root, "missing"), process.env.LH_AUTH_FILE, "\\\\host\\share\\notes.pdf"]) {
		assert.equal((await post({ ...create, sources: [{ path: name, directory: false }] })).status, 409);
	}
	assert.equal((await post({ ...create, folderId: "gone" })).status, 409);
	assert.equal((await post({ ...create, sources: Array(65).fill(file) })).status, 409);
	assert.equal((await post({ ...create, sources: [file, { ...file, directory: true }] })).status, 409);
	assert.equal(stores.chatStore.listChats().length, total);
});

test("missing defaults are reported, skipped and retained for the next lesson", async () => {
	const initial = await (await post(get)).json();
	const saved = await (await post({ ...save, revision: initial.revision, sources: [file, directory] })).json();
	fs.unlinkSync(file.path);
	try {
		const preview = await (await settings(req(get))).json();
		assert.deepEqual(preview.unavailable, [file.path]);
		assert.deepEqual(preview.sources, [file, directory]);
		const result = await (await post({ ...create, folderId, sourceRevision: saved.revision, sources: saved.sources })).json();
		assert.deepEqual(result.skippedSources, [file.path]);
		assert.deepEqual(stores.chatStore.getChat(result.id)?.lessonSources, [directory]);
		const missing = path.join(root, "other.md");
		const rejected = await post({ ...create, folderId, sourceRevision: saved.revision, sources: [{path: missing, directory: false}] });
		assert.deepEqual((await rejected.json()).invalid, [missing]);
		assert.equal((await post({ ...save, revision: saved.revision, sources: [file] })).status, 200);
	} finally { fs.writeFileSync(file.path, "restored"); }
	const next = await (await desktop(req({ title: "Proofs", folderId }))).json();
	assert.deepEqual(stores.chatStore.getChat(next.id)?.lessonSources, [file]);
	assert.deepEqual((await (await post(get)).json()).unavailable, []);
});

test("a sleeping disk cannot block other requests and timed out defaults are skipped", async t => {
	const original = fs.promises.stat;
	t.mock.method(fs.promises, "stat", (name: string) => name === file.path ? new Promise(() => {}) : original(name));
	const preview = await (await post(get)).json();
	assert.deepEqual(preview.unavailable, [file.path]);
});

test("recheck the defaults after async validation before writing the chat", async t => {
	const original = fs.promises.stat;
	let changed = false;
	t.mock.method(fs.promises, "stat", (name: string) => {
		if (!changed && name === file.path) {
			const state = stores.sourceOrganizationStore.read();
			const folder = state.folders.find(f => f.id === folderId)!;
			folder.defaultSources = [directory];
			stores.sourceOrganizationStore.write(state);
			changed = true;
		}
		return original(name);
	});
	const count = stores.chatStore.listChats().length;
	assert.equal((await post({ ...create, folderId })).status, 409);
	assert.equal(changed, true);
	assert.equal(stores.chatStore.listChats().length, count);
});

test("storage failures are distinct from invalid paths and placement rolls back the new session", async t => {
	const initial = await (await post(get)).json();
	const count = stores.chatStore.listChats().length;
	t.mock.method(stores.sourceOrganizationStore, "write", () => { throw new Error("offline"); });
	const failed = await post({ ...save, revision: initial.revision, sources: [] });
	assert.equal(failed.status, 500);
	assert.match((await failed.json()).error, /save folder defaults/);
	const session = await post({ ...create, folderId });
	assert.match((await session.json()).error, /save this session/);
	assert.equal(stores.chatStore.listChats().length, count);
});

test("browse pagination reaches the last file and rejects invalid offsets", async () => {
	const dir = path.join(root, "chapters");
	fs.mkdirSync(dir);
	for (let n = 0; n < 151; n++) fs.writeFileSync(path.join(dir, String(n) + ".txt"), "data");
	const body = { action: "browse-sources", path: dir };
	const page = await (await post(body)).json();
	assert.equal(page.next, 150);
	const last = await (await post({ ...body, offset: page.next })).json();
	assert.equal(last.next, undefined);
	assert.equal(new Set([...page.entries, ...last.entries].map(entry => entry.path)).size, 151);
	assert.equal((await post({ ...body, offset: -1 })).status, 400);
});

test("mapped drives outside the local volume list are excluded before path resolution", async () => {
	const { onLocalDrive, localDrives } = await import("../src/server/lesson-drives.ts");
	const local = ["C:\\", "D:\\"];
	assert.equal(onLocalDrive("Z:\\Course", local), false);
	assert.equal(onLocalDrive("\\\\nas\\course", local), false);
	assert.equal(onLocalDrive("d:/Course", local), true);
	assert.equal(onLocalDrive(root, await localDrives()), true);
});

test("Windows rejects device, stream, relative and ambiguous spellings", { skip: process.platform !== "win32" }, async () => {
	for (const name of [file.path + "::$DATA", "C:notes.md", "\\\\?\\" + file.path, path.join(root, "nul.txt"), file.path + ".", file.path + " "]) {
		const response = await post({ ...create, sources: [{ path: name, directory: false }] });
		assert.equal(response.status, 409);
		assert.deepEqual((await response.json()).invalid, [name]);
	}
});

test("Files uploads are separate copies in app data, can become defaults, and honor policy", async () => {
	const upload = (name: string, paired = true) => {
		const form = new FormData();
		form.set("file", new File(["Finite sets"], name));
		return mobilePost(new Request(url + "?upload=lesson", { method: "POST", headers: paired ? headers : {}, body: form }));
	};
	assert.equal((await upload("study.md", false)).status, 403);
	assert.equal((await upload("study.exe")).status, 400);
	const copy = await (await upload("study.md")).json();
	assert.ok(copy.path, JSON.stringify(copy));
	assert.equal(path.dirname(path.dirname(copy.path)), path.join(root, "lesson-uploads"));
	assert.equal(fs.readFileSync(copy.path, "utf8"), "Finite sets");
	assert.notEqual((await (await upload("study.md")).json()).path, copy.path);
	const previous = await (await post(get)).json();
	const saved = await (await post({ ...save, revision: previous.revision, sources: [copy] })).json();
	const result = await (await desktop(req({ title: "Sets", folderId, sourceRevision: saved.revision, sources: [copy] }))).json();
	assert.deepEqual(stores.chatStore.getChat(result.id)?.lessonSources, [copy]);
	stores.settingsStore.writeSettings({ version: 1, agent: { fileAccess: { restricted: true, folders: [directory.path] } } });
	const outside = path.join(directory.path, "link");
	fs.symlinkSync(path.dirname(copy.path), outside, "junction");
	assert.equal((await post({ action: "browse-sources", path: outside })).status, 403);
	assert.equal((await post({ ...create, sources: [{ path: outside, directory: true }] })).status, 409);
	assert.equal((await post({ action: "browse-sources", path: root })).status, 403);
	assert.deepEqual((await (await post({ action: "browse-sources" })).json()).entries, [directory]);
	const restricted = await (await post({ ...create, folderId })).json();
	assert.deepEqual(restricted.skippedSources, [copy.path]);
	assert.equal(stores.chatStore.getChat(restricted.id)?.lessonSources, undefined);
	assert.equal((await upload("new.md")).status, 409);
});

test("paired teaching edits and desktop share a revision independent of the target date", async () => {
	const { PUT } = await import("../app/api/study/route.ts");
	const { id } = await (await desktop(req(create))).json();
	const report = async () => (await mobileGet(new Request(url + "?view=session-progress&id=" + id, { headers }))).json();
	assert.equal((await report()).teaching.mode, "usual");
	const choice = { id, action: "set-teaching", mode: "compare", revision: 0 };
	assert.equal((await mobilePost(req(choice, false))).status, 403);
	assert.equal((await post({ ...choice, mode: "other" })).status, 400);
	assert.equal((await PUT(req(choice))).status, 200);
	assert.equal((await report()).teaching.mode, "compare");
	assert.equal((await post(choice)).status, 409);
	assert.equal((await post({ ...choice, mode: "guided", revision: 1 })).status, 200);
	assert.equal((await PUT(req({ id, previous: null, targetDate: "2099-01-18" }))).status, 200);
	assert.deepEqual(stores.chatStore.getChat(id)?.teaching, { mode: "guided", revision: 2 });
	assert.equal((await PUT(req({ ...choice, revision: 2, mode: "usual" }))).status, 200);
	assert.equal((await report()).targetDate, "2099-01-18");
});

test("session dates persist across desktop and paired mobile, including edits, clears and stale saves", async () => {
	const { GET, PUT } = await import("../app/api/study/route.ts");
	const targetDate = "2099-02-01";
	const before = stores.chatStore.listChats().length;
	for (const bad of ["2024-01-01", "2099-02-29", "01-02-2099", false]) {
		assert.equal((await post({ ...create, targetDate: bad })).status, 400);
		assert.equal((await desktop(req({ ...create, targetDate: bad }))).status, 400);
	}
	assert.equal(stores.chatStore.listChats().length, before);
	const { id } = await (await desktop(req({ ...create, targetDate }))).json();
	const chat = stores.chatStore.getChat(id)!;
	const mobile = () => mobileGet(new Request(url + "?view=session-progress&id=" + id, { headers }));
	assert.equal((await (await mobile()).json()).targetDate, targetDate);
	const edit = { id, action: "set-target-date", previous: targetDate, targetDate: "2099-01-18" };
	assert.equal((await mobilePost(req(edit, false))).status, 403);
	assert.equal((await post(edit)).status, 200);
	const desktopReport = await (await GET(new Request("http://localhost/api/study?session=" + id))).json();
	assert.equal(desktopReport.targetDate, edit.targetDate);
	assert.equal((await PUT(req(edit))).status, 409);
	assert.equal((await PUT(req({ id, targetDate: null, previous: edit.targetDate }))).status, 200);
	assert.equal((await (await mobile()).json()).targetDate, undefined);
	const updated = stores.chatStore.getChat(id)!;
	assert.deepEqual(updated, { ...chat, targetDate: null });
	const { id: phoneID } = await (await post({ ...create, targetDate })).json();
	assert.equal(stores.chatStore.getChat(phoneID)?.targetDate, targetDate);
	assert.equal((await post({ ...edit, id: "../bad" })).status, 404);
	stores.chatStore.saveTree(id, { version: 1, nodes: [{ id: "cpu", title: "CPU" }], edges: [] });
	const endpoint = url + "?view=readiness&id=" + id;
	assert.equal((await mobileGet(new Request(endpoint))).status, 403);
	const phonePlan = await mobileGet(new Request(endpoint, { headers }));
	const desktopPlan = await GET(new Request("http://localhost/api/study?view=readiness&session=" + id));
	assert.equal(phonePlan.status, 200);
	assert.equal(phonePlan.headers.get("cache-control"), "no-store");
	const report = await phonePlan.json();
	const desktopReadiness = await desktopPlan.json();
	// The first starting check opens at request time on each device.
	assert.ok(report.topics[0].due <= Date.now() && desktopReadiness.topics[0].due <= Date.now());
	assert.deepEqual(report, { ...desktopReadiness, topics: [{ ...desktopReadiness.topics[0], due: report.topics[0].due }] });
	assert.equal(report.topics[0].level, "unscored");
	assert.equal(report.topics[0].score, undefined);
});
