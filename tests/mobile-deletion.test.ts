import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { CourseRecord } from "../src/store/research-courses.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mobile-deletion-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { stores } = await import("../src/server/stores.ts");
const { graphRevision } = await import("../src/server/graph.ts");
const desktop = await import("../app/api/research/[id]/route.ts");
const research = await import("../app/api/research/route.ts");
const folderCourse = (folderId: string) => research.GET(new Request("http://localhost/api/research?folderId=" + folderId));
const { courseDirectory, readCourse, saveCourse } = await import("../src/store/research-courses.ts");
const { PATHS } = await import("../config.ts");
const token = "n".repeat(43);
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const post = (body: unknown, paired = true) => mobilePost(new Request(url, {
	method: "POST", headers: paired ? headers : {}, body: JSON.stringify(body),
}));
const library = async () => (await mobileGet(new Request(url, { headers }))).json();
const removeSession = ({ id, title, updatedAt }: { id: string; title: string; updatedAt: string }) =>
	({ action: "delete-session", id, title, updatedAt });
const removeCourse = (c: CourseRecord) => ({ action: "delete-course", courseId: c.id, revision: c.revision });
const desktopDelete = (course: CourseRecord, body: unknown) => desktop.DELETE(new Request("http://localhost/api/research/" + course.id, {
	method: "DELETE", body: JSON.stringify(body),
}), { params: Promise.resolve({ id: course.id }) });

beforeEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(root);
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
	companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
});

function setupCourse(legacy = false) {
	const id = "course_" + randomUUID();
	const folderId = "folder_" + (legacy ? randomUUID() : id);
	const active = stores.chatStore.createChat("Active", undefined, { courseId: id });
	const old = stores.chatStore.createChat("Earlier lesson");
	fs.writeFileSync(path.join(PATHS.chats, old.id + ".json"), JSON.stringify({
		...old, course: { courseId: id, lessonId: "first" },
	}));
	const course: CourseRecord = {
		id, folderId, chatId: active.id, goal: "Ecology", status: "ready", limit: 3, usage: { tokens: 0, cost: 0 },
		revision: 0, updated: "", activity: "", history: [], excluded: [], note: "Notes",
		progress: { first: { chatId: old.id, done: true, note: "Prior notes" } },
	};
	saveCourse(course);
	const paper = path.join(courseDirectory(id), "paper");
	fs.mkdirSync(paper);
	fs.writeFileSync(path.join(paper, "original.pdf"), "paper");
	stores.sourceOrganizationStore.write({ version: 1,
		folders: [{ id: folderId, name: course.goal, parentId: null, createdAt: "now" }],
		placements: { [active.id]: { folderId }, [old.id]: { folderId: null } },
	});
	stores.graphStore.appendCoverage({ chatId: active.id, fp: "active", tokens: 1, foldedAt: "now" });
	return { course, active, old, folderId };
}

test("only a paired device with the current title and activity can remove a session, keeping graph content", async () => {
	const chat = stores.chatStore.createChat("Practice", "practice");
	const kept = stores.chatStore.createChat("Other");
	const request = removeSession(chat);
	assert.equal((await post({ action: "delete-session", id: chat.id })).status, 400);
	stores.sourceOrganizationStore.write({ version: 1, folders: [], placements: { [chat.id]: { folderId: null } } });
	stores.graphStore.appendNode({ id: "node", name: "Node", statement: "Statement", aliases: [], createdAt: "now",
		provenance: [{ chatId: chat.id, messageId: "m" }] });
	stores.graphStore.appendCoverage({ chatId: chat.id, fp: "fp", tokens: 1, foldedAt: "now" });
	stores.graphStore.appendCheckpoint({ chatId: chat.id, foldedAt: "now" });
	const job = stores.jobStore.createJob({ chatId: chat.id, kind: "research", toolCallId: "call" });
	assert.equal((await post(request, false)).status, 403);
	assert.equal((await post(request)).status, 409);
	stores.jobStore.updateJob(job.id, { status: "done" });
	assert.equal((await post({ ...request, updatedAt: "earlier" })).status, 409);
	const renamed = stores.chatStore.renameChat(chat.id, "New title");
	assert.equal((await post(request)).status, 409);
	assert.equal(stores.graphStore.readCoverage().length, 1);
	assert.deepEqual(await (await post(removeSession(renamed))).json(), { ok: true });
	assert.equal(stores.chatStore.getChat(chat.id), null);
	assert.equal(stores.jobStore.getJob(job.id), null);
	assert.deepEqual(stores.sourceOrganizationStore.read().placements, {});
	assert.deepEqual(stores.graphStore.readCoverage(), []);
	assert.deepEqual(stores.graphStore.readCheckpoints(), []);
	assert.equal(stores.graphStore.readNodes()[0]?.id, "node");
	assert.equal((await library()).lessons[0].id, kept.id);
	assert.equal((await post(removeSession(renamed))).status, 404);
});

test("course deletion preflights every chat, including history, without changing a busy or stale selection", async () => {
	const { course, active, old } = setupCourse();
	const request = removeCourse(course);
	assert.equal((await post({ action: "delete-course", courseId: course.id })).status, 400);
	assert.equal((await post(request, false)).status, 403);
	assert.equal((await post({ ...request, courseId: "../chats" })).status, 404);
	assert.equal((await post({ ...request, revision: 0 })).status, 409);
	assert.equal((await post(removeSession(active))).status, 409);
	assert.equal((await post(removeSession(old))).status, 409);
	assert.deepEqual((await library()).lessons.map((row: { courseId: string }) => row.courseId), [course.id, course.id]);
	beginTurn(old.id);
	try { assert.equal((await post(request)).status, 409); }
	finally { endTurn(old.id); }
	const job = stores.jobStore.createJob({ kind: "research", chatId: old.id, toolCallId: "busy" });
	assert.equal((await post(request)).status, 409);
	stores.jobStore.updateJob(job.id, { status: "done" });
	const host = globalThis as { __lhCompaction?: unknown; __lhExtractionRuns?: unknown };
	const { __lhCompaction, __lhExtractionRuns } = host;
	try {
		host.__lhCompaction = { inFlight: new Map([[active.id, Promise.resolve()]]) };
		assert.equal((await post(request)).status, 409);
		host.__lhCompaction = __lhCompaction;
		host.__lhExtractionRuns = { running: new Map(), inFlight: new Set([old.id]), lastStartedAt: 0 };
		assert.equal((await post(request)).status, 409);
	} finally { host.__lhCompaction = __lhCompaction; host.__lhExtractionRuns = __lhExtractionRuns; }
	course.status = "searching";
	saveCourse(course);
	assert.equal((await post(removeCourse(course))).status, 409);
	assert.deepEqual(readCourse(course.id), course);
	assert.ok(stores.chatStore.getChat(active.id));
	assert.ok(stores.chatStore.getChat(old.id));
	assert.equal(stores.graphStore.readCoverage().length, 1);
});

test("course deletion uses stored bindings, removes unlisted history and keeps unrelated contents of its folder", async () => {
	const { course, active, old, folderId } = setupCourse();
	const kept = stores.chatStore.createChat("Unrelated");
	const other = stores.chatStore.createChat("Different course", undefined, { courseId: "course_" + randomUUID() });
	course.progress = { stale: { chatId: kept.id, done: false, note: "" } };
	saveCourse(course);
	const state = stores.sourceOrganizationStore.read();
	state.placements[kept.id] = { folderId };
	stores.sourceOrganizationStore.write(state);
	assert.deepEqual(await (await post(removeCourse(course))).json(), { ok: true });
	assert.equal(fs.existsSync(courseDirectory(course.id)), false);
	assert.equal(stores.chatStore.getChat(active.id), null);
	assert.equal(stores.chatStore.getChat(old.id), null);
	assert.ok(stores.chatStore.getChat(other.id));
	assert.ok(stores.chatStore.getChat(kept.id));
	assert.deepEqual(stores.graphStore.readCoverage(), []);
	assert.deepEqual(stores.sourceOrganizationStore.read(), { ...state, placements: { [kept.id]: { folderId } } });
});

for (const client of ["mobile", "desktop"]) {
	const remove = (course: CourseRecord, mode?: unknown, revision = course.revision) => client === "mobile"
		? post({ ...removeCourse(course), revision, mode })
		: desktopDelete(course, { revision, mode });

	test(client + " rejects invalid deletion modes and stale revisions, preserving graph content by default", async () => {
		const { course, active } = setupCourse();
		const node = { id: "node", name: "Node", statement: "Statement", aliases: [], createdAt: "now",
			provenance: [{ chatId: active.id, messageId: "m" }] };
		stores.graphStore.appendNode(node);
		for (const mode of ["delete-all", null, false]) assert.equal((await remove(course, mode)).status, 400);
		assert.equal((await remove(course, "delete-nodes", course.revision - 1)).status, 409);
		assert.ok(stores.chatStore.getChat(active.id));
		assert.deepEqual(stores.graphStore.readNodes(), [node]);
		assert.equal((await remove(course)).status, 200);
		assert.deepEqual(stores.graphStore.readNodes(), [node]);
		assert.equal(stores.chatStore.getChat(active.id), null);
	});

	test(client + " deletes graph traces only for verified course chats, including history", async () => {
		const { course, active, old, folderId } = setupCourse();
		const kept = stores.chatStore.createChat("Other");
		course.progress = { stale: { chatId: kept.id, done: false, note: "" } };
		saveCourse(course);
		const state = stores.sourceOrganizationStore.read();
		state.placements[kept.id] = { folderId };
		stores.sourceOrganizationStore.write(state);
		const node = (id: string, ...ids: string[]) => ({ id, name: id, statement: id, aliases: [], createdAt: "now",
			provenance: ids.map(chatId => ({ chatId, messageId: "m" })) });
		stores.graphStore.appendNode(node("exclusive", active.id, old.id));
		stores.graphStore.appendNode(node("shared", active.id, kept.id));
		stores.graphStore.appendNode(node("unrelated", kept.id));
		const response = await remove(course, "delete-nodes");
		assert.equal(response.status, 200);
		if (client === "desktop") {
			const result = await response.json();
			assert.deepEqual(result.deletedChatIds.sort(), [active.id, old.id].sort());
			assert.equal(result.graphRevision, graphRevision());
		}
		assert.deepEqual(stores.graphStore.readNodes(), [node("shared", kept.id), node("unrelated", kept.id)]);
		assert.deepEqual(stores.sourceOrganizationStore.read(), { ...state, placements: { [kept.id]: { folderId } } });
		assert.ok(stores.chatStore.getChat(kept.id));
		assert.equal(fs.existsSync(courseDirectory(course.id)), false);
	});
}

test("desktop requires a valid revision and preserves the course while a lesson is busy", async () => {
	const { course, old } = setupCourse();
	const lookup = await folderCourse(course.folderId!);
	assert.equal(lookup.status, 200);
	assert.equal((await lookup.json()).course.id, course.id);
	for (const body of [null, {}, { revision: "1" }]) assert.equal((await desktopDelete(course, body)).status, 400);
	beginTurn(old.id);
	try { assert.equal((await desktopDelete(course, { revision: course.revision, mode: "delete-nodes" })).status, 409); }
	finally { endTurn(old.id); }
	assert.deepEqual(readCourse(course.id), course);
	assert.ok(stores.chatStore.getChat(old.id));
	assert.equal((await desktopDelete(course, { revision: course.revision, mode: "preserve-graph" })).status, 200);
	assert.deepEqual(stores.sourceOrganizationStore.read().folders, []);
});

test("the saved folder association identifies legacy courses and the last linked chat leaves no empty folder", async () => {
	const { course, folderId } = setupCourse(true);
	assert.deepEqual(await (await folderCourse("folder_" + course.id)).json(), { course: null });
	assert.equal((await (await folderCourse(folderId)).json()).course.id, course.id);
	assert.equal((await desktopDelete(course, { revision: course.revision })).status, 200);
	assert.deepEqual(stores.sourceOrganizationStore.read().folders, []);
	assert.deepEqual(await (await folderCourse(folderId)).json(), { course: null });
});

test("ambiguous folder associations fail closed without modifying interrupted courses", async () => {
	const { course, folderId } = setupCourse(true);
	const other: CourseRecord = { ...course, id: "course_" + randomUUID(), status: "searching" };
	saveCourse(other);
	assert.equal((await folderCourse(folderId)).status, 409);
	assert.deepEqual(readCourse(other.id), other);
});

test("deleting an unpublished course with no chats leaves unrelated folders alone", async () => {
	const id = "course_" + randomUUID();
	const course: CourseRecord = {
		id, folderId: "personal", goal: "Ecology", status: "stopped", limit: 3, usage: { tokens: 0, cost: 0 },
		revision: 0, updated: "", activity: "", history: [], excluded: [], progress: {},
	};
	saveCourse(course);
	const state = { version: 1 as const, folders: [{ id: "personal", parentId: null, name: "Ecology", createdAt: "now" }], placements: {} };
	stores.sourceOrganizationStore.write(state);
	assert.equal((await post(removeCourse(course))).status, 200);
	assert.equal(fs.existsSync(courseDirectory(id)), false);
	assert.deepEqual(stores.sourceOrganizationStore.read(), state);
});

test("failed unlink leaves the course available to retry, then removes the empty generated folder", async () => {
	const { course } = setupCourse();
	const request = removeCourse(course);
	const original = stores.chatStore.deleteChat;
	let attempts = 0;
	try {
		stores.chatStore.deleteChat = id => attempts++ === 0 && original(id);
		assert.equal((await post(request)).status, 500);
		assert.deepEqual(readCourse(course.id), course);
		const remaining = stores.chatStore.listChats();
		assert.equal(remaining.length, 1);
		assert.deepEqual(Object.keys(stores.sourceOrganizationStore.read().placements), [remaining[0]!.id]);
	} finally { stores.chatStore.deleteChat = original; }
	assert.equal((await post(request)).status, 200);
	assert.equal(stores.chatStore.listChats().length, 0);
	assert.deepEqual(stores.sourceOrganizationStore.read(), { version: 1, folders: [], placements: {} });
});
