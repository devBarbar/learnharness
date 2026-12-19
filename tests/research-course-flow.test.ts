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
const { courseDirectory, readCourse, publicCourse } = await import("../src/store/research-courses.ts");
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
		fake.setResponses([fauxAssistantMessage(JSON.stringify({ lessons: input.current ? [] : lessons, changes: "New population." })), fauxAssistantMessage('{"supported":["lesson-1","lesson-2"]}')]);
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
		return { ...brief([paper(input.directory, 2)]), gaps: [{ title: "Context", reason: "Adults not studied", stage: "coverage" }] };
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
	assert.equal(before.draft!.gaps.length, 1);
	assert.deepEqual(read(id).draft?.gaps, []);
	assert.throws(() => parseRoadmap('{"lessons":[{"title":"Missing","goal":"Why","paperIds":["outside"]}]}', read(id).draft!), /supporting papers/);
});

test("empty review retries with a wider budget and replaces the failed brief", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (input.limit === 6) return { ...brief([]), gaps: [{ title: "Study", reason: "Invalid independent evidence checker response" }] };
		assert.equal(input.limit, 40);
		assert.equal(input.question, "New focus");
		return brief([paper(input.directory, 1)]);
	} });
	const { id } = worker.create("Original focus", 6).course;
	await setImmediate();
	const first = read(id);
	assert.match((await researchGet(new URLSearchParams(), id).json()).course.emptyReason, /couldn’t verify/);
	const retry = { action: "retry", revision: first.revision, question: "New focus", limit: 40 };
	assert.throws(() => worker.act(id, { ...retry, limit: 41 }));
	worker.act(id, retry);
	assert.throws(() => worker.act(id, retry), /course changed/);
	await setImmediate();
	const next = read(id);
	assert.equal(next.draft?.papers.length, 1);
	assert.equal(next.draft?.gaps.length, 0);
	assert.throws(() => worker.act(id, { ...retry, revision: next.revision }), /isn.t available/);
});

test("empty follow-up retry uses the new focus and keeps the approved edition intact", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (!input.question) return { ...brief([paper(input.directory, 1)]),
			gaps: [{ title: "Recall", reason: "Long-term retention unknown", stage: "coverage" }] };
		assert.deepEqual(input.priorCoverage, ["Long-term retention unknown"]);
		return { ...brief([]), searches: ["service · failed"], gaps: [{ title: "Unavailable", reason: "Search failed", stage: "search" }] };
	} });
	const { id } = worker.create("Original focus", 6).course;
	await setImmediate();
	const act = (action: string, extra = {}) => worker.act(id, { action, revision: read(id).revision, ...extra });
	fake.setResponses([fauxAssistantMessage(JSON.stringify({ lessons: [{ title: "One", goal: "Why?", paperIds: [read(id).draft!.papers[0]!.id] }] })), fauxAssistantMessage('{"supported":["lesson-1"]}')]);
	act("approve");
	await setImmediate();
	const approved = read(id).current;
	assert.ok(approved);
	act("expand", { question: "First" });
	await setImmediate();
	assert.match((await researchGet(new URLSearchParams(), id).json()).course.emptyReason, /any search service/);
	act("retry", { question: "Second", limit: 12 });
	await setImmediate();
	assert.equal(read(id).question, "Second");
	assert.deepEqual(read(id).current, approved);
	act("decline");
	assert.equal(read(id).status, "ready");
	assert.deepEqual(read(id).current, approved);
});

test("an empty brief distinguishes rejected evidence and reconstructs old attempt counts", () => {
	const saved = { id: "fixture", status: "review", goal: "Recall", progress: {}, usage: { tokens: 0, cost: 0 },
		updated: "", limit: 6, activity: "", history: [], excluded: [], revision: 3 } as const;
	const draft: Brief = { ...brief([]), gaps: [
		{ title: "Paper", url: "https://doi.org/10.1234/one", reason: "Wrong sample", stage: "rejected" },
		{ title: "Query", reason: "No eligible search hits" },
	] };
	const response = publicCourse({ ...saved, draft, history: [], excluded: [] });
	assert.match(response.emptyReason!, /didn’t support a finding/);
	assert.equal(response.draft?.checked, 1);
	assert.equal(draft.checked, undefined);
});

test("repeated empty searches remember rejections until the focus changes", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (input.question) {
			assert.equal(input.retryGaps, undefined);
			return brief([]);
		}
		if (input.retryGaps) return { ...brief([]), checked: 0 };
		return { ...brief([]), checked: 1, gaps: [{ title: "Study", stage: "rejected", reason: "Wrong sample", url: "https://doi.org/10.1234/one" }] };
	} });
	const { id } = worker.create("Recall", 6).course;
	await setImmediate();
	for (const question of ["", "", "Changed"]) {
		worker.act(id, { action: "retry", question, revision: read(id).revision });
		await setImmediate();
		assert.equal(read(id).status, "review");
		assert.equal(read(id).draft?.gaps.length, question ? 0 : 1);
		if (!question) assert.equal(read(id).draft?.checked, 1);
	}
});

test("a smaller retry budget preserves unchecked failures and counts a retried DOI once", async () => {
	const gaps: Brief["gaps"] = ["a", "b", "c"].map(title => ({
		title, url: "https://doi.org/10.1234/" + title, reason: "Missing quote", stage: "verification",
	}));
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (!input.retryGaps) return { ...brief([]), checked: 3, gaps };
		assert.equal(input.limit, 1);
		return { ...brief([]), checked: 1, gaps: [{ ...gaps[0]!, attempts: 2 }] };
	} });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	worker.act(id, { action: "retry", limit: 1, revision: read(id).revision });
	await setImmediate();
	const result = read(id);
	assert.equal(result.draft?.checked, 3);
	assert.deepEqual(result.draft?.gaps.map(g => g.attempts ?? 1), [2, 1, 1]);
	assert.match(publicCourse(result).emptyReason!, /retry the checks/);
	result.draft!.gaps.forEach(g => { g.attempts = 2; });
	assert.match(publicCourse(result).emptyReason!, /failed twice/);
});

test("resuming a partial brief remembers decisions and drops leads that were checked", async () => {
	const lead = { title: "Another study", doi: "10.1234/ONE" };
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (!input.retryGaps) {
			input.checkpoint({ ...brief([paper(input.directory, 1)]), leads: [lead], checked: 2,
				gaps: [{ title: "Excluded", reason: "Different population", stage: "rejected", url: "https://doi.org/10.1234/two" }] });
			throw new Error("Interrupted");
		}
		assert.equal(input.retryGaps[0]?.stage, "rejected");
		return { ...brief([]), checked: 1, gaps: [{ title: lead.title, reason: "No evidence", stage: "rejected", url: "https://doi.org/10.1234/one" }] };
	} });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	assert.equal(read(id).status, "failed");
	worker.act(id, { action: "retry", revision: read(id).revision });
	await setImmediate();
	const result = read(id);
	assert.equal(result.status, "review");
	assert.equal(result.draft?.checked, 3);
	assert.equal(result.draft?.gaps.length, 2);
	assert.deepEqual(result.draft?.leads, []);
});

test("a narrower search with no new papers preserves existing findings and reports the outcome", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (!input.existing.length) return { ...brief([paper(input.directory, 1)]),
			gaps: [{ title: "Recall", reason: "One-year results unavailable", stage: "coverage" },
				{ title: "Comparison pending", reason: "Not compared yet", stage: "comparison" }] };
		assert.deepEqual(input.priorCoverage, ["One-year results unavailable"]);
		return { ...brief([]), summary: "", searches: ["retention"] };
	} });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const first = read(id);
	worker.act(id, { action: "adjust", question: "Recall after a week", exclude: [], revision: first.revision });
	await setImmediate();
	const result = read(id);
	assert.equal(result.status, "review");
	assert.deepEqual(result.draft?.papers, first.draft?.papers);
	assert.equal(result.draft?.summary, first.draft?.summary);
	assert.match(result.reviewNote!, /no new verified papers/);
	assert.deepEqual(result.draft?.gaps, first.draft?.gaps);
});

test("mixed checks describe both causes and a current outage takes precedence over exhausted retries", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async () => brief([]) });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const record = read(id);
	record.draft!.gaps = [
		{ title: "Study", reason: "Wrong sample", stage: "rejected" },
		{ title: "Other", reason: "Missing journal", stage: "access" },
	];
	assert.match(publicCourse(record).emptyReason!, /1 didn’t support a finding.*1 failed access/);
	record.draft!.gaps.push({ title: "Third", reason: "Unchecked", stage: "verification", attempts: 2 });
	record.draft!.searches = ["recall · failed"];
	assert.match(publicCourse(record).emptyReason!, /couldn’t reach any search service/);
});

test("temporary access failures advise the same retry that the paper queue allows", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async () => brief([]) });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const record = read(id);
	for (const reason of ["api.crossref.org returned HTTP 503", "HTTP 429", "fetch failed", "Request timed out"]) {
		const gap = { title: "Study", stage: "access" as const, reason, attempts: 1, url: "https://doi.org/10.1234/one" };
		record.draft!.gaps = [gap];
		assert.match(publicCourse(record).emptyReason!, /Search again to retry/);
		record.draft!.gaps.push({ title: "Other", stage: "rejected", reason: "Different population" });
		assert.match(publicCourse(record).emptyReason!, /Search again to retry/);
		gap.attempts++;
		assert.match(publicCourse(record).emptyReason!, /skipped/);
		assert.doesNotMatch(publicCourse(record).emptyReason!, /Search again to retry/);
	}
});

test("a partial brief surfaces a journal service outage without changing stored evidence", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => ({
		...brief([paper(input.directory, 1)]),
		gaps: [{ title: "Second paper", stage: "access", reason: "Couldn’t reach OpenAlex to confirm the journal. Try again later." }],
	}) });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const record = read(id);
	assert.match(publicCourse(record).draft?.checkWarning ?? "", /OpenAlex was unavailable/);
	assert.equal(record.draft?.checkWarning, undefined);
});

test("targeted retry preserves verified papers, replaces a failed DOI and rejects stale or spent actions", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (!input.checksOnly) return { ...brief([paper(input.directory, 1)]), checked: 2,
			gaps: [{ title: "Test 2", stage: "access", reason: "HTTP 503", url: "https://doi.org/10.0000/example.2" }] };
		assert.equal(input.existing.length, 1);
		assert.equal(input.retryGaps?.[0]?.stage, "access");
		return brief([paper(input.directory, 2)]);
	} });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const first = publicCourse(read(id));
	assert.equal(first.draft?.retryCount, 1);
	const retry = { action: "retryChecks", revision: first.revision };
	worker.act(id, retry);
	assert.throws(() => worker.act(id, retry), /course changed/);
	await setImmediate();
	const result = publicCourse(read(id));
	assert.deepEqual(result.draft?.papers.map(p => p.title), ["Test 1", "Test 2"]);
	assert.equal(result.draft?.checked, 2);
	assert.equal(result.draft?.checkWarning, undefined);
	assert.throws(() => worker.act(id, { ...retry, revision: result.revision }), /isn.t available/);
});

test("a failed retry in a follow-up keeps the proposal, approved course and earlier comparison warning", async () => {
	let plans = 0;
	const worker = createCourseService({ engine, research: async input => {
		if (!input.question) return brief([paper(input.directory, 1)]);
		const gap = { title: "Third", stage: "access" as const, reason: "HTTP 503", url: "https://doi.org/10.0000/example.3" };
		if (input.checksOnly) return { ...brief([]), summary: "", gaps: [{ ...gap, attempts: 2 }] };
		return { ...brief([paper(input.directory, 2)]), summary: "", gaps: [gap,
			{ title: "Comparison pending", stage: "comparison", reason: "Not yet compared" }] };
	}, plan: async input => {
		plans++;
		return { changes: "Changes", lessons: [{ id: "l1", title: "Recall", goal: "Recall", requires: [], paperIds: [input.brief.papers[0]!.id] }] };
	} });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const act = (action: string, extra = {}) => worker.act(id, { action, revision: read(id).revision, ...extra });
	act("approve");
	await setImmediate();
	act("expand", { question: "Long-term retention?" });
	await setImmediate();
	const first = read(id);
	assert.ok(first.proposed?.length);
	act("retryChecks");
	await setImmediate();
	const result = publicCourse(read(id));
	assert.equal(result.status, "review");
	assert.equal(result.draft?.retryCount, 0);
	assert.ok(result.draft?.gaps.some(g => g.stage === "comparison"));
	assert.deepEqual(result.proposed, first.proposed);
	assert.deepEqual(result.current, first.current);
	assert.equal(plans, 2);
});

test("a successful follow-up retry replans before approval and keeps the approved edition intact", async () => {
	let plans = 0;
	const worker = createCourseService({ engine, research: async input => {
		if (!input.question) return brief([paper(input.directory, 1)]);
		if (input.checksOnly) return brief([paper(input.directory, 3)]);
		return { ...brief([paper(input.directory, 2)]), gaps: [
			{ title: "Third", stage: "access", reason: "HTTP 503", url: "https://doi.org/10.0000/example.3" },
		] };
	}, plan: async input => {
		plans++;
		return { changes: "Changes " + plans, lessons: [{ id: "l1", title: "Recall", goal: "Recall", requires: [],
			paperIds: input.brief.papers.map(p => p.id) }] };
	} });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const act = (action: string, extra = {}) => worker.act(id, { action, revision: read(id).revision, ...extra });
	act("approve");
	await setImmediate();
	act("expand", { question: "Long-term retention?" });
	await setImmediate();
	const first = read(id);
	assert.equal(first.proposed?.[0]?.paperIds.length, 1);
	act("retryChecks");
	await setImmediate();
	const result = read(id);
	assert.equal(plans, 3);
	assert.equal(result.status, "review");
	assert.equal(result.proposed?.[0]?.paperIds.length, 2);
	assert.equal(result.changes, "Changes 3");
	assert.deepEqual(result.current, first.current);
	act("approve");
	assert.equal(read(id).current?.brief.papers.length, 3);
});

test("waiting journal checks survive a smaller retry, then leave the queue exactly once", async () => {
	const worker = createCourseService({ engine, plan: planCourse, research: async input => {
		if (!input.checksOnly) return { ...brief([paper(input.directory, 1)]), checked: 1,
			gaps: [2, 3].map(n => ({ title: "Test " + n, stage: "deferred" as const, attempts: 0,
				reason: "Waiting", url: "https://doi.org/10.0000/example." + n, pmcid: "PMC" + n })) };
		return brief([paper(input.directory, input.existing.length + 1)]);
	} });
	const { id } = worker.create("Recall", 1).course;
	await setImmediate();
	for (const n of [1, 2]) {
		const record = read(id);
		const first = publicCourse(record);
		assert.equal(first.draft?.checked, n);
		assert.equal(first.draft?.retryCount, 1);
		assert.match(first.draft?.checkWarning ?? "", n === 1 ? /2 papers are still waiting/ : /1 paper is still waiting/);
		record.draft!.papers = [];
		assert.match(publicCourse(record).emptyReason ?? "", /waiting for a journal check. Search again/);
		worker.act(id, { action: "retryChecks", revision: first.revision });
		await setImmediate();
	}
	const final = publicCourse(read(id)).draft!;
	assert.equal(final.checked, 3);
	assert.equal(final.papers.length, 3);
	assert.equal(final.checkWarning, undefined);
	assert.deepEqual(final.gaps, []);
});

test("approval ends journal checks and preserves unchecked titles as unverified links only", async () => {
	const worker = createCourseService({ engine, research: async input => ({
		...brief([paper(input.directory, 1)]), checked: 1, gaps: [{ title: "Not yet read", stage: "deferred",
			reason: "Waiting", url: "https://doi.org/10.0000/example.2", attempts: 0 }],
	}), plan: async input => ({ changes: "", lessons: [{ id: "l1", title: "Recall", goal: "Recall", requires: [],
		paperIds: input.brief.papers.map(p => p.id) }] }) });
	const { id } = worker.create("Recall", 2).course;
	await setImmediate();
	worker.act(id, { action: "approve", revision: read(id).revision });
	await setImmediate();
	const approved = read(id).current!.brief;
	assert.equal(approved.checked, 1);
	assert.equal(approved.papers.length, 1);
	assert.deepEqual(approved.gaps, []);
	assert.deepEqual(approved.leads, [{ title: "Not yet read", doi: "10.0000/example.2", availability: "ready" }]);
});

test("lesson audit narrows a goal even when the overclaim cites a valid paper ID", async () => {
	const saved = paper(directory, 21);
	const propose = (title: string) => fauxAssistantMessage(JSON.stringify({ lessons: [{ title, goal: title, paperIds: [saved.id] }] }));
	fake.setResponses([propose("Adults remembered twice as much after one year"), fauxAssistantMessage('{"supported":[], "reason":"wrong duration"}'),
		propose("Recall after a week"), fauxAssistantMessage('{"supported":["lesson-1"]}')]);
	const result = await planCourse({ goal: "Recall", brief: brief([saved]), engine: engine(), signal: new AbortController().signal, usage() {} });
	assert.equal(result.lessons[0]?.title, "Recall after a week");
});

test("checking saved titles prioritizes known copies and preserves the approved course until approval", async () => {
	const worker = createCourseService({ engine, research: async input => {
		if (!input.leadChecks) return { ...brief([paper(input.directory, 1)]), checked: 1, leads: [
			{ title: "Unknown", doi: "10.0000/example.3" },
			{ title: "Open", doi: "10.0000/example.2", availability: "ready" as const },
		] };
		assert.equal(input.checksOnly, true);
		assert.deepEqual(input.leadChecks.map(p => p.title), ["Open"]);
		assert.equal(input.limit, 1);
		return brief([paper(input.directory, 2)]);
	}, plan: async input => ({ changes: "New study", lessons: [...(input.current?.lessons ?? []),
		{ id: input.current ? "b" : "a", title: "Study", goal: "Recall", requires: [], paperIds: [input.brief.papers[0]!.id] }] }) });
	const { id } = worker.create("Recall", 2).course;
	const act = (action: string, limit?: number) => worker.act(id, { action, limit, revision: read(id).revision });
	await setImmediate();
	act("approve");
	await setImmediate();
	const current = read(id).current;
	assert.throws(() => act("checkLeads", 3), /saved titles/);
	const stale = read(id).revision;
	act("checkLeads", 1);
	await setImmediate();
	assert.throws(() => worker.act(id, { action: "checkLeads", limit: 1, revision: stale }));
	assert.deepEqual(read(id).current, current);
	assert.equal(read(id).draft?.papers.length, 1);
	assert.equal(read(id).proposed?.length, 2);
	act("approve");
	assert.equal(read(id).current?.brief.papers.length, 2);
	assert.deepEqual(read(id).current?.brief.leads?.map(p => p.title), ["Unknown"]);
	assert.equal(read(id).limit, 2);
});
