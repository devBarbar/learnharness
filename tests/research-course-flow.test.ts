import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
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
const { courseDirectory, readCourse, publicCourse, saveCourse } = await import("../src/store/research-courses.ts");
const { createCourseService, researchGet, researchPost } = await import("../src/server/research-courses.ts");
const { courseContext } = await import("../src/server/course-context.ts");
const { parseCoursePlan, planCourse } = await import("../src/server/course-roadmap.ts");
const { savePaper } = await import("../src/store/course-papers.ts");
const { stores } = await import("../src/server/stores.ts");
const { latestTree, derivePlanStatusesLh } = await import("../src/core/contracts/plan.ts");
const { projectView } = await import("../src/core/view.ts");
const { mobileInput, mobileSession } = await import("../src/server/companion/mobile-session.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { newUserMessage, needsContinuation, pendingQuestionOf } = await import("../src/core/native-messages.ts");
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
const opening = (paperId: string) => ({ opening: "Wie würdest du das Erinnern untersuchen?", openingPaperId: paperId });
const audited = fauxAssistantMessage('{"approved":true}');
const service = createCourseService({
	engine,
	research: async input => {
		const n = input.existing.length + 1;
		return brief([paper(input.directory, n)]);
	},
	plan: async input => {
		const id = input.brief.papers[0]!.id;
		const topics = [
			{ id: "design", title: "Studienaufbau", goal: "Was wurde verglichen?", requires: [], paperIds: [id] },
			{ id: "recall", title: "Erinnerung", goal: "Wie lange?", requires: ["design"], paperIds: [id] },
			{ id: "limits", title: "Grenzen", goal: "Was bleibt unklar?", requires: ["design"], paperIds: [id] },
		];
		const proposal = input.current
			? { topics: [{ ...topics[1], title: "Erinnerung im Vergleich" }], changes: "Die Ergebnisse widersprechen sich. Die Dauer bleibt unklar." }
			: { topics, ...opening(id) };
		fake.setResponses([fauxAssistantMessage(JSON.stringify(proposal)), audited]);
		return planCourse(input);
	},
});

function quiz(nodeId: string) {
	return { ...fauxAssistantMessage(fauxToolCall("quiz", {
		nodeId, type: "check", question: "Which?", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }],
		explanation: "The first.", correctAnswer: "one",
	}), { stopReason: "toolUse" }), id: "pending-" + nodeId };
}

test("desktop and paired devices share one Teach session and keep pending papers separate", async () => {
	const { course } = service.create("Wie funktioniert das Erinnern?", 4);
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
	assert.ok(ready.chatId);
	const [firstOpen, secondOpen] = await Promise.all([post(ready, "open"), post(ready, "open")]);
	const opened = await firstOpen.json();
	assert.equal(opened.chatId, ready.chatId);
	assert.equal((await secondOpen.json()).chatId, opened.chatId);
	const chat = () => stores.chatStore.getChat(opened.chatId)!;
	const firstChat = chat();
	const binding = { courseId: id };
	assert.deepEqual(firstChat.course, binding);
	assert.deepEqual(latestTree(projectView(firstChat.messages)), firstChat.tree);
	assert.deepEqual(firstChat.tree?.edges, [{ from: "design", to: "recall" }, { from: "design", to: "limits" }]);
	assert.equal(derivePlanStatusesLh(firstChat.tree!, firstChat.messages).current, null);
	assert.equal(firstChat.messages.some(m => m.role === "user"), false);
	assert.equal(needsContinuation(firstChat.messages), false);
	const session = await (await get("id=" + opened.chatId)).json();
	assert.deepEqual(session.course, binding);
	assert.deepEqual(session.items.map((i: { role: string }) => i.role), ["plan", "assistant"]);
	assert.match(session.items[1].text, /Wie würdest du.*papers\/.*v=1&page=1/);
	const current = () => courseContext(binding, opened.chatId);
	assert.equal((await post(ready, "note", { note: "Revisit intervals" })).status, 200);
	assert.equal((await post(ready, "open", { lessonId: "lesson-1" })).status, 409);
	assert.equal((await post(read(id), "progress", { lessonId: "lesson-1", done: true, note: "" })).status, 409);
	assert.match(current().handoff, /Revisit intervals/);
	assert.throws(() => courseContext(binding, "other"));
	assert.equal(stores.sourceOrganizationStore.read().placements[opened.chatId]?.folderId, opened.course.folderId);
	const expand = async () => {
		service.act(id, { revision: read(id).revision, action: "expand", question: "What about adults?" });
		await setImmediate();
		const preview = read(id);
		assert.equal(preview.status, "review", preview.error);
		assert.equal(preview.proposed?.length, 3);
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
	const pendingQuiz = quiz("recall");
	stores.chatStore.saveMessages(opened.chatId, [...chat().messages, newUserMessage("Was ist anders?"), pendingQuiz]);
	assert.ok(beginTurn(opened.chatId));
	assert.equal((await post(next, "approve")).status, 409);
	endTurn(opened.chatId);
	assert.equal((await post(next, "approve")).status, 200);
	assert.equal(current().activeId, "recall");
	assert.equal(pendingQuestionOf(chat().messages)?.messageId, pendingQuiz.id);
	assert.equal(mobileSession(chat()).question?.question, "Which?");
	assert.deepEqual(latestTree(projectView(chat().messages)), chat().tree);
	assert.equal(chat().tree?.nodes[1]?.title, "Erinnerung im Vergleich");
	assert.deepEqual(chat().tree?.nodes[2], firstChat.tree?.nodes[2]);
	assert.match(JSON.stringify(mobileSession(chat()).items), /Ergebnisse widersprechen/);
	assert.equal(service.act(id, { action: "open", revision: first.revision }).chatId, opened.chatId);
	assert.equal((await post(next, "approve")).status, 409);
	assert.equal(current().papers.length, 2);
	assert.match(current().comparison!.text, /Ergebnisse widersprechen/);
	assert.ok(current().comparison!.paperIds.includes(next.draft!.papers[0]!.id));
	assert.equal(current().version, 2);
	assert.equal((await get(pending + "&v=2")).status, 200);
	assert.equal((await get(pending + "&v=2", false)).status, 403);
	const original = ready.current!.brief.papers[0]!;
	assert.equal((await (await get(query(original.id) + "&v=1")).json()).text, quote + 1);
	assert.equal((await researchGet(new URLSearchParams(), id).json()).course.note, "Revisit intervals");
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
	assert.throws(() => parseCoursePlan('{"topics":[{"title":"Missing","goal":"Why","paperIds":["outside"]}]}', read(id).draft!), /supporting papers/);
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
	const source = read(id).draft!.papers[0]!.id;
	fake.setResponses([fauxAssistantMessage(JSON.stringify({ topics: [{ id: "one", title: "One", goal: "Why?", requires: [], paperIds: [source] }], ...opening(source) })), audited]);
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
		return { ...(input.current ? { changes: "Changes" } : opening(input.brief.papers[0]!.id)), topics: [{ id: "l1", title: "Recall", goal: "Recall", requires: [], paperIds: [input.brief.papers[0]!.id] }] };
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
		return { ...(input.current ? { changes: "Changes " + plans } : opening(input.brief.papers[0]!.id)), topics: [{ id: "l1", title: "Recall", goal: "Recall", requires: [],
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
	}), plan: async input => ({ ...opening(input.brief.papers[0]!.id), topics: [{ id: "l1", title: "Recall", goal: "Recall", requires: [],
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
	const propose = (title: string) => fauxAssistantMessage(JSON.stringify({ topics: [{ id: "recall", title, goal: title, requires: [], paperIds: [saved.id] }], ...opening(saved.id) }));
	fake.setResponses([propose("Adults remembered twice as much after one year"), fauxAssistantMessage('{"supported":[], "reason":"wrong duration"}'),
		propose("Recall after a week"), audited]);
	const result = await planCourse({ goal: "Recall", brief: brief([saved]), engine: engine(), signal: new AbortController().signal, usage() {} });
	assert.equal(result.topics[0]?.title, "Recall after a week");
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
	}, plan: async input => ({ ...(input.current ? { changes: "New study" } : opening(input.brief.papers[0]!.id)), topics: [...(input.current?.lessons ?? []),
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

for (const count of [0, 1, 3, 7]) test("converts " + count + " earlier chats once and leaves original work read-only", async () => {
	const { id } = service.create("Wie viel bleibt in Erinnerung?", 3).course;
	await setImmediate();
	const c = read(id);
	const source = c.draft!.papers[0]!;
	const labels = ["Studiendesign", "Erinnerung", "Verzögerung"];
	const lessons = Array.from({ length: Math.max(labels.length, count) }, (_, i) => ({
		title: labels[i] ?? "Thema " + i,
		id: "lesson-" + (i + 1), goal: "Was wurde untersucht?", paperIds: [source.id], requires: i ? ["lesson-" + i] : [],
	}));
	c.current = { version: 1, brief: c.draft!, lessons };
	delete c.draft;
	c.status = "ready";
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { deleteChatSession } = await import("../src/server/chats.ts");
	for (const [i, topic] of lessons.slice(0, count).entries()) {
		const old = stores.chatStore.createChat(topic.title);
		const history = { ...old, course: { courseId: id, lessonId: topic.id },
			updatedAt: new Date(i * 1000).toISOString(),
			messages: [newUserMessage("Mein Erklärungsversuch " + i), ...(count === 7 && i > 0 ? [] : [quiz(topic.id)])] };
		fs.writeFileSync(path.join(directory, "chats", old.id + ".json"), JSON.stringify(history));
		c.progress[topic.id] = { chatId: old.id, done: i === 0, note: "Meine Notiz " + i };
	}
	saveCourse(c);
	if (count === 1) {
		const original = stores.publishCourseChat;
		try {
			stores.publishCourseChat = () => { throw new Error("Interrupted"); };
			assert.throws(() => service.act(id, { action: "open", revision: c.revision }), /Interrupted/);
			assert.equal(read(id).chatId, undefined);
		} finally { stores.publishCourseChat = original; }
	}
	const responses = await Promise.all([post(c, "open"), post(c, "open")]);
	const opened = await responses[0]!.json();
	assert.equal((await responses[1]!.json()).chatId, opened.chatId);
	const restart = createCourseService();
	assert.equal(restart.act(id, { action: "open", revision: c.revision }).chatId, opened.chatId);
	assert.ok(opened.chatId);
	const chat = stores.chatStore.getChat(opened.chatId)!;
	assert.equal(stores.chatStore.listChats().filter(r => r.course?.courseId === id && !r.course.lessonId).length, 1);
	assert.equal(chat.tree?.edges.length, lessons.length - 1);
	assert.deepEqual(latestTree(projectView(chat.messages)), chat.tree);
	assert.equal(needsContinuation(chat.messages), false);
	assert.equal(pendingQuestionOf(chat.messages), null);
	const session = mobileSession(chat);
	assert.equal(session.items.filter(i => i.role === "assistant").length, 1);
	const text = session.items.at(-1)!.text;
	assert.match(text, /Wie würdest du/);
	if (count) {
		assert.match(text, /Mein Erklärungsversuch/);
		assert.match(text, /Meine Notiz/);
		assert.match(text, /abgeschlossen markiert/);
		assert.match(text, /offene Frage/);
		const history = courseContext({ courseId: id }, chat.id).handoff;
		assert.match(history, /Which\?/);
		assert.doesNotMatch(history, /The first\./);
	} else assert.doesNotMatch(text, /offene Frage|Zuletzt|Notiz/);
	for (const entry of Object.values(c.progress)) {
		const old = stores.chatStore.getChat(entry.chatId)!;
		const archived = await (await get("id=" + old.id)).json();
		assert.equal(archived.readOnly, true);
		assert.equal(archived.question, undefined);
		if (pendingQuestionOf(old.messages)) {
			const question = archived.items.find((i: { role: string }) => i.role === "question").text;
			assert.match(question, /Which\?/);
			assert.match(question, /One/);
			assert.match(question, /Two/);
			assert.doesNotMatch(question, /The first\.|Correct answer/);
		}
		assert.equal((await handleChatInput(old.id, { type: "text", text: "more" })).status, 409);
		assert.equal(mobileInput(old, { action: "text", text: "more", revision: archived.revision }), undefined);
		assert.equal((await deleteChatSession(old.id, "preserve-graph")).ok, false);
		assert.deepEqual(stores.chatStore.getChat(entry.chatId), old);
	}
	assert.deepEqual(read(id).progress, c.progress);
	assert.deepEqual(read(id).current, c.current);
});

test("a stale approval refreshes the comparison and preserves the exact saved reply and retry", async () => {
	const { id } = service.create("Wie lange?", 3).course;
	const act = (action: string, extra = {}) => service.act(id, { action, revision: read(id).revision, ...extra });
	await setImmediate();
	act("approve");
	await setImmediate();
	const chatId = act("open").chatId!;
	act("expand", { question: "Was bleibt unklar?" });
	assert.equal(act("open").chatId, chatId);
	await setImmediate();
	const previous = read(id);
	const chat = stores.chatStore.getChat(chatId)!;
	const tree = { ...chat.tree!, version: 2, nodes: [...chat.tree!.nodes, { ...chat.tree!.nodes[0]!, id: "detour", title: "Grundlage" }] };
	const answer = newUserMessage("My explanation");
	const notice = { ...fauxAssistantMessage("Die Belege reichen für meine Formulierung nicht aus. Versuche es mit denselben Quellen erneut."), id: "notice" };
	const { newPlanBlockMessage } = await import("../src/core/native-messages.ts");
	const display = newPlanBlockMessage("detour", { kind: "full", nodes: tree.nodes, edges: tree.edges });
	const plan = chat.messages.find(m => m.role === "toolResult" && m.toolName === "plan_init")!;
	const rewrite = { ...fauxAssistantMessage(fauxToolCall("plan_init", { mermaid: "graph TD" }), { stopReason: "toolUse" }), id: "rewrite" };
	if (rewrite.content[0]?.type !== "toolCall" || plan.role !== "toolResult") assert.fail();
	rewrite.content[0].id = "detour";
	const result = { ...plan, id: "rewrite-result", toolCallId: "detour",
		details: { ok: true, tree: { ...tree, nodes: tree.nodes.map(n => ({ ...n })), edges: tree.edges.map(e => ({ ...e })) } } };
	stores.chatStore.saveMessages(chatId, [...chat.messages, answer, rewrite, result, notice, display], tree);
	const failed = stores.chatStore.getChat(chatId)!;
	assert.deepEqual(mobileInput(failed, { action: "resume-lesson", revision: mobileSession(failed).revision }), { type: "retry" });
	assert.equal(act("approve").course.status, "planning");
	await setImmediate();
	const refreshed = read(id);
	assert.equal(refreshed.status, "review", refreshed.error);
	assert.equal(refreshed.current?.version, 1);
	assert.ok(refreshed.planTopics?.some(t => t.id === "detour"));
	assert.ok(refreshed.proposed?.some(t => t.id === "detour"));
	assert.throws(() => service.act(id, { action: "approve", revision: previous.revision }));
	act("approve");
	const final = stores.chatStore.getChat(chatId)!;
	assert.equal(final.messages.filter(m => m.id === answer.id).length, 1);
	assert.equal(final.tree?.nodes.at(-1)?.id, "detour");
	assert.deepEqual(latestTree(projectView(final.messages)), final.tree);
	assert.match(mobileSession(final).items.at(-1)!.text, /denselben Quellen/);
	assert.deepEqual(mobileInput(final, { action: "resume-lesson", revision: mobileSession(final).revision }), { type: "retry" });
	assert.equal(read(id).current?.version, 2);
});

test("planning retries the approved papers without repeating research or exposing an unsupported diagnostic", async () => {
	let searches = 0;
	const worker = createCourseService({ engine, research: async input => {
		searches++;
		return brief([paper(input.directory, 5)]);
	}, plan: planCourse });
	const { id } = worker.create("Recall", 3).course;
	await setImmediate();
	const source = read(id).draft!.papers[0]!;
	const diagnostic = (text: string) => fauxAssistantMessage(JSON.stringify({ topics: [
		{ id: "one", title: "Recall", goal: "How?", paperIds: [source.id], requires: [] },
	], opening: text, openingPaperId: source.id }));
	const overclaim = diagnostic("Why is it permanent?");
	const reject = fauxAssistantMessage('{"approved":false,"reason":"unsupported"}');
	fake.setResponses([overclaim, reject, overclaim, reject]);
	worker.act(id, { action: "approve", revision: read(id).revision });
	await setImmediate();
	assert.equal(read(id).status, "failed");
	assert.equal(read(id).chatId, undefined);
	fake.setResponses([diagnostic("What changed?"), audited]);
	worker.act(id, { action: "retry", revision: read(id).revision });
	await setImmediate();
	const chat = stores.chatStore.getChat(read(id).chatId!)!;
	assert.equal(searches, 1);
	assert.doesNotMatch(JSON.stringify(chat), /permanent/);
	assert.match(JSON.stringify(chat), /What changed/);
	const a = { id: "a", title: "One", goal: "How?", paperIds: [source.id], requires: ["b"] };
	const b = { ...a, id: "b", requires: ["a"] };
	for (const topics of [[a], [a, b], [a, a]]) assert.throws(() => parseCoursePlan(JSON.stringify({ topics, ...opening(source.id) }), brief([source])));
});
