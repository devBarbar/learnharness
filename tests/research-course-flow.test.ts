import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Course, Paper, Brief } from "../src/core/contracts/research-course.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-course-flow-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const { courseDirectory, readCourse } = await import("../src/store/research-courses.ts");
const { createCourseService, researchGet, researchPost } = await import("../src/server/research-courses.ts");
const { lessonContext } = await import("../src/server/course-context.ts");
const { parseRoadmap, planCourse } = await import("../src/server/course-roadmap.ts");
const { savePaper } = await import("../src/store/course-papers.ts");
const { stores } = await import("../src/server/stores.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const token = "z".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const post = (course: Course, action: string, fields = {}, paired = true) => mobilePost(new Request(url, {
	method: "POST", headers: paired ? headers : {}, body: JSON.stringify({ action: "research", courseId: course.id,
		request: { action, revision: course.revision, ...fields } }),
}));
const get = (query: string, paired = true) => mobileGet(new Request(url + "?" + query, { headers: paired ? headers : {} }));
const read = (id: string) => readCourse(id);
const quote = "Students recalled the same facts after a week.";

function paper(root: string, n: number): Paper {
	return savePaper(root, {
		doi: "10.0000/example." + n, year: 2020, title: "Test " + n, url: "https://example.org/study",
		kind: "study", journal: "Journal", format: "pdf", reviewEvidence: "fixture", accessed: "2020",
		finding: quote, quote, page: 1, population: "Students", design: "Trial", limitations: "Same facts",
	}, tinyPdf([{ runs: [{ text: quote + n, x: 50, y: 680 }] }]), [{ page: 1, text: quote + n }]);
}

function brief(papers: Paper[]): Brief {
	return { papers, gaps: [], conflicts: [], searches: [], summary: "Test finding" };
}

const fake = createFauxCore({ tokenSize: { min: 128, max: 128 } });
const engine = () => ({ model: fake.getModel(), streamFn: fake.streamSimple });
const service = createCourseService({
	engine,
	research: async input => {
		const n = input.existing.length + 1;
		return brief([paper(input.directory, n)]);
	},
	plan: async input => {
		const id = input.brief.papers[0]!.id;
		const lessons = ["Comparison", "Limitations"].map(title => ({ title, goal: "Explain " + title, paperIds: [id] }));
		fake.setResponses([fauxAssistantMessage(JSON.stringify({ lessons: input.current ? [] : lessons, changes: "New population." }))]);
		return planCourse(input);
	},
});

test("desktop and paired devices share a course without exposing pending papers to a lesson", async () => {
	const { course } = service.create("Study memory", 4);
	const id = course.id;
	await setImmediate();
	const first = read(id);
	assert.equal(first.status, "review");
	assert.equal(first.current, undefined);
	assert.equal((await get("view=courses", false)).status, 403);
	assert.equal((await post(first, "approve", {}, false)).status, 403);
	assert.equal(researchPost({ action: "open", lessonId: "lesson-1", revision: first.revision }, id).status, 409);
	assert.equal((await (await get("view=courses&courseId=" + id)).json()).course.id, id);
	service.act(id, { action: "approve", revision: first.revision });
	await setImmediate();
	const ready = read(id);
	assert.equal(ready.status, "ready", ready.error);
	assert.equal(ready.current?.lessons.length, 2);
	const opened = await (await post(ready, "open", { lessonId: "lesson-1" })).json();
	assert.ok(opened.chatId);
	const firstChat = stores.chatStore.getChat(opened.chatId)!;
	assert.deepEqual(firstChat.course, { courseId: id, lessonId: "lesson-1" });
	assert.equal((await (await get("id=" + opened.chatId)).json()).course.courseId, id);
	stores.chatStore.saveMessages(opened.chatId, [newUserMessage("The test itself might help.")]);
	const progress = await (await post(opened.course, "progress", { lessonId: "lesson-1", done: true, note: "Revisit intervals" })).json();
	const second = service.act(id, { revision: progress.course.revision, action: "open", lessonId: "lesson-2" });
	assert.notEqual(second.chatId, firstChat.id);
	assert.equal(service.act(id, { revision: second.course.revision, action: "open", lessonId: "lesson-2" }).chatId, second.chatId);
	const binding = { courseId: id, lessonId: "lesson-2" };
	const current = () => lessonContext(binding, second.chatId!);
	assert.match(current().handoff, /Revisit intervals/);
	assert.match(current().handoff, /test itself might help/);
	assert.throws(() => lessonContext(binding, firstChat.id), /changed/);
	assert.equal(stores.sourceOrganizationStore.read().placements[second.chatId!]?.folderId, second.course.folderId);
	const expand = async () => {
		service.act(id, { revision: read(id).revision, action: "expand", question: "What about adults?" });
		await setImmediate();
		const preview = read(id);
		assert.equal(preview.status, "review", preview.error);
		assert.equal(preview.proposed?.length, 2);
		assert.equal(current().papers.length, 1);
		return preview;
	};
	const proposal = await expand();
	const query = (paperId: string) => "view=passage&courseId=" + id + "&page=1&paperId=" + paperId;
	const pending = query(proposal.draft!.papers[0]!.id);
	assert.equal((await get(pending + "&v=1")).status, 404);
	assert.equal((await get(pending + "&draft=" + proposal.revision)).status, 200);
	assert.equal((await post(proposal, "decline")).status, 200);
	assert.equal(current().version, 1);
	const next = await expand();
	assert.equal((await post(proposal, "approve")).status, 409);
	assert.equal((await post(next, "approve")).status, 200);
	assert.equal((await post(next, "approve")).status, 409);
	assert.equal(current().papers.length, 2);
	assert.equal(current().version, 2);
	assert.equal((await get(pending + "&v=2")).status, 200);
	assert.equal((await get(pending + "&v=2", false)).status, 403);
	const original = ready.current!.brief.papers[0]!;
	assert.equal((await (await get(query(original.id) + "&v=1")).json()).text, quote + 1);
	assert.equal((await researchGet(new URLSearchParams(), id).json()).course.progress["lesson-1"].done, true);
	fs.writeFileSync(path.join(courseDirectory(id), original.id, "original.pdf"), "changed");
	assert.throws(current, /missing or changed/);
	assert.equal((await get(query(original.id) + "&v=1")).status, 409);
});

test("stop prevents a late result from publishing, retry recovers an eligible checkpoint", async () => {
	let run = 0;
	let release!: () => void;
	const wait = new Promise<void>(resolve => { release = resolve; });
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (++run === 1) {
			input.checkpoint(brief([paper(input.directory, 1)]));
			await wait;
			return brief([paper(input.directory, 3)]);
		}
		assert.equal(input.existing.length, 1);
		return brief([paper(input.directory, 2)]);
	} });
	const { id } = worker.create("Interrupted", 2).course;
	const firstRevision = read(id).revision;
	const act = (action: string) => worker.act(id, { revision: read(id).revision, action });
	act("stop");
	assert.equal(read(id).status, "stopped");
	act("retry");
	assert.throws(() => worker.act(id, { action: "stop", revision: firstRevision }), /course changed/);
	release();
	await setImmediate();
	assert.deepEqual(read(id).draft?.papers.map(p => p.title), ["Test 1", "Test 2"]);
	const before = read(id);
	worker.act(id, { action: "adjust", question: "", exclude: [before.draft!.papers[0]!.id], revision: before.revision });
	assert.deepEqual(read(id).draft?.papers.map(p => p.title), ["Test 2"]);
	assert.throws(() => parseRoadmap('{"lessons":[{"title":"Missing","goal":"Why","paperIds":["outside"]}]}', read(id).draft!), /supporting papers/);
});
