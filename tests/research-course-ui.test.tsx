import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Course, Brief, Paper } from "../src/core/contracts/research-course.ts";
import { ResearchCourses, CoursePanel, ApprovedCourse } from "../components/research-course.tsx";
import { ReviewBrief } from "../components/research-brief.tsx";
import { PaperCitation } from "../components/paper-citation.tsx";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { mdComponents } from "../components/md-blocks.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const paper: Paper = {
	id: "paper_1", title: "Recall in school", doi: "10.1/test", year: 2020, journal: "Journal",
	url: "https://example.test/article", format: "pdf", checksum: "abc", accessed: "2020-05-01",
	reviewEvidence: "Reviewed article", kind: "study", population: "Schoolchildren", design: "Experiment",
	finding: "Better recall", limitations: "Repeated test", page: 6, quote: "A first test could help recall.",
};
const brief: Brief = {
	summary: "Five-week recall", papers: [paper], gaps: [{ title: "Adults", reason: "No eligible sample", url: "javascript:alert(1)" }],
	conflicts: ["Different follow-up results"], searches: ["retrieval practice"],
};
const draft: Course = {
	id: "course_1", revision: 3, goal: "Recall", updated: "2020-05-01", limit: 6, status: "review", activity: "",
	usage: { tokens: 10, cost: 0.1 }, progress: {}, draft: brief,
};
const lesson = { id: "l1", title: "The first test", goal: "Interpret Figure 2", paperIds: [paper.id], requires: [] };
const ready: Course = {
	...draft, status: "ready", draft: undefined, current: { version: 1, brief, lessons: [lesson] },
	progress: { l1: { chatId: "chat_1", done: true, note: "Check practice effect" } },
};

test("a partial brief distinguishes coverage, conflicts and gaps and only links the reviewed draft", () => {
	const html = renderToStaticMarkup(<ReviewBrief course={draft} submit={() => assert.fail()} />);
	for (const item of ["Better recall", "Repeated test", "Different follow-up results", "No eligible sample",
		"Exclude Recall in school", "draft=3&amp;page=6", "Approve and start course"]) assert.ok(html.includes(item), item);
	assert.doesNotMatch(html, /javascript:|Start lesson/);
	const empty = renderToStaticMarkup(<ReviewBrief course={{ ...draft, draft: { ...brief, papers: [] } }} submit={() => assert.fail()} />);
	assert.match(empty, /No eligible full texts/);
	assert.doesNotMatch(empty, /Approve and start course/);
	const interrupted = renderToStaticMarkup(<ReviewBrief course={{ ...draft, emptyReason: "We couldn’t verify the evidence.", draft: { ...brief, papers: [],
		gaps: [{ title: "Study", reason: "Invalid independent evidence checker response" }] } }} submit={() => assert.fail()} />);
	assert.match(interrupted, /couldn.t verify/i);
	assert.match(interrupted, /Search again/);
	assert.doesNotMatch(interrupted, /No eligible full texts/);
});

test("course shows one note, archived lessons and versioned citations without a lesson picker", () => {
	const html = renderToStaticMarkup(<ApprovedCourse course={ready} submit={() => assert.fail()} question="" />);
	for (const item of ["Course note", "Check practice effect", "/chat/chat_1", "Read only", "v=1&amp;page=6", "Research this question"]) assert.ok(html.includes(item), item);
	assert.doesNotMatch(html, /draft=|Start lesson|Lesson complete|Roadmap/);
});

test("the lesson Markdown renderer keeps old version links clickable and drops arbitrary targets", () => {
	const html = renderToStaticMarkup(<MessageResponse components={{ ...mdComponents, a: PaperCitation }}>
		{"[Figure 2](/api/research/course_1/papers/paper_1?v=1&page=5) [untrusted](https://example.test)"}
	</MessageResponse>);
	assert.match(html, /href="\/api\/research\/course_1\/papers\/paper_1\?v=1&amp;page=5"/);
	assert.doesNotMatch(html, /href="https:/);
});

test("home does no research on mount, and selecting a saved brief starts no search", async () => {
	const requests: string[] = [];
	const ui = await mountPluginChrome({ activate() {} }, <ResearchCourses topic="Memory" disabled={false} />, {
		fetch: async (url, init) => {
			requests.push((init?.method ?? "GET") + " " + url);
			return Response.json(String(url) === "/api/research" ? { courses: [draft] } : { course: draft });
		},
	});
	try {
		assert.deepEqual(requests, []);
		await ui.click(ui.document.querySelector("button")!);
		assert.deepEqual(requests, ["GET /api/research"]);
		const saved = Array.from(ui.document.querySelectorAll("button")).find(node => node.textContent?.includes("Recall"));
		assert.ok(saved);
		await ui.click(saved);
		assert.deepEqual(requests, ["GET /api/research", "GET /api/research/course_1"]);
		assert.match(ui.document.body.textContent!, /Review the research brief/);
	} finally { await ui.close(); }
});

for (const removeTraces of [false, true]) test(`deleting a saved course ${removeTraces ? "removes traces by request" : "keeps the graph by default"}`, async () => {
	const requests: unknown[] = [];
	let deleted: string[] | undefined;
	const ui = await mountPluginChrome({ activate() {} },
		<ResearchCourses sidebar topic="" disabled={false} onDeleted={ids => { deleted = ids; }} />, {
			fetch: async (url, init) => {
				if (init?.method === "DELETE") {
					requests.push([url, JSON.parse(String(init.body))]);
					return Response.json({ ok: true, deletedChatIds: ["linked"], graphRevision: 11 });
				}
				return Response.json({ courses: requests.length ? [] : [ready] });
			},
		});
	const button = (selector: string) => ui.document.querySelector<HTMLButtonElement>(selector)!;
	const traces = () => ui.document.querySelector<HTMLInputElement>('[data-testid="delete-traces-checkbox"]')!;
	try {
		const revisions: number[] = [];
		window.addEventListener("lh:graph-revision", event => revisions.push((event as CustomEvent).detail.revision));
		await ui.click(button("button"));
		const trash = () => button('[aria-label^="Delete course"]');
		await ui.click(trash());
		assert.match(ui.document.body.textContent!, /Delete research course\?/);
		assert.ok(!traces().checked);
		traces().checked = true;
		await ui.click(traces());
		await ui.click(button('[data-testid="delete-cancel"]'));
		assert.deepEqual(requests, []);
		await ui.click(trash());
		assert.ok(!traces().checked);
		if (removeTraces) {
			traces().checked = true;
			await ui.click(traces());
		}
		await ui.click(button('[data-testid="delete-confirm"]'));
		assert.deepEqual(requests, [["/api/research/course_1", { revision: ready.revision, mode: removeTraces ? "delete-nodes" : "preserve-graph" }]]);
		assert.deepEqual(deleted, ["linked"]);
		assert.deepEqual(revisions, [11]);
		assert.match(ui.document.body.textContent!, /Your courses will appear here/);
	} finally { await ui.close(); }
});

test("opening an approved course requests its one chat without a lesson or a new search", async () => {
	const writes: unknown[] = [];
	const ui = await mountPluginChrome({ activate() {} }, <CoursePanel id={ready.id} initial={ready} close={() => {}} />, {
		fetch: async (_url, init) => {
			if (init?.body) writes.push(JSON.parse(String(init.body)));
			return Response.json({ course: ready, chatId: "chat_course" });
		},
	});
	try {
		assert.deepEqual(writes, [{ action: "open", revision: ready.revision }]);
		assert.doesNotMatch(ui.document.body.textContent!, /Start lesson|Roadmap|Lesson complete/);
	} finally { await ui.close(); }
});

for (const approve of [false, true]) test(approve ? "approve all proposed additions together" : "decline without changing the course", async () => {
	const writes: unknown[] = [];
	let course: Course = {
		...ready, status: "review", draft: { ...brief, papers: [{ ...paper, id: "paper_2", title: "Delayed test" }] },
		proposed: [lesson], changes: "Longer follow-up",
	};
	const ui = await mountPluginChrome({ activate() {} }, <CoursePanel id={course.id} lesson={{ courseId: course.id }} question="" close={() => {}} />, {
		fetch: async (_url, init) => {
			if (init?.body) {
				writes.push(JSON.parse(String(init.body)));
				course = { ...ready, current: { ...ready.current!, version: approve ? 2 : 1 } };
			}
			return Response.json({ course });
		},
	});
	try {
		assert.match(ui.document.body.textContent!, /The plan would stay the same/);
		assert.match(ui.document.body.textContent!, /Longer follow-up/);
		assert.ok(ui.document.querySelector('a[href$="paper_2?draft=3&page=6"]'));
		assert.ok(ui.document.querySelector('a[href$="paper_1?v=1&page=6"]'));
		assert.deepEqual(writes, []);
		const button = Array.from(ui.document.querySelectorAll("button")).find(node => node.textContent === (approve ? "Approve changes" : "Keep current course"));
		assert.ok(button);
		await ui.click(button);
		assert.deepEqual(writes, [{ action: approve ? "approve" : "decline", revision: 3 }]);
		assert.match(ui.document.body.textContent!, approve ? /Version 2/ : /Version 1/);
		assert.match(ui.document.body.textContent!, /Check practice effect/);
		assert.doesNotMatch(ui.document.body.textContent!, /Proposed additions/);
	} finally { await ui.close(); }
});

test("stale approvals show a conflict and never replay approval for the new version", async () => {
	let latest = draft;
	const writes: unknown[] = [];
	const ui = await mountPluginChrome({ activate() {} }, <CoursePanel id={draft.id} close={() => {}} />, {
		fetch: async (_url, init) => {
			if (init?.body) {
				writes.push(JSON.parse(String(init.body)));
				latest = { ...draft, revision: 4, draft: { ...brief, summary: "Updated scope" } };
				return Response.json({ error: "Review the latest version" }, { status: 409 });
			}
			return Response.json({ course: latest });
		},
	});
	try {
		const approve = Array.from(ui.document.querySelectorAll("button")).find(node => node.textContent === "Approve and start course");
		assert.ok(approve);
		await ui.click(approve);
		assert.match(ui.document.body.textContent!, /Review the latest version/);
		const reload = Array.from(ui.document.querySelectorAll("button")).find(node => node.textContent === "Reload");
		assert.ok(reload);
		await ui.click(reload);
		assert.match(ui.document.body.textContent!, /Updated scope/);
		assert.ok(ui.document.querySelector('a[href$="paper_1?draft=4&page=6"]'));
		assert.deepEqual(writes, [{ revision: 3, action: "approve" }]);
	} finally { await ui.close(); }
});

test("a citation opens the saved passage in place with a download of the same PDF", async () => {
	const href = "/api/research/course_1/papers/paper_1?v=1&page=6";
	const requests: string[] = [];
	const ui = await mountPluginChrome({ activate() {} }, <PaperCitation href={href}>Page 6</PaperCitation>, {
		fetch: async url => {
			requests.push(String(url));
			return Response.json({ title: "Test", page: 6, pages: 7, text: "First test context", format: "pdf" });
		},
	});
	try {
		assert.deepEqual(requests, []);
		await ui.click(ui.document.querySelector("a")!);
		assert.deepEqual(requests, [href + "&view=text"]);
		assert.match(ui.document.body.textContent!, /First test context/);
		assert.equal(ui.document.querySelector("a[download]")?.getAttribute("href"), href);
	} finally { await ui.close(); }
});

test("researching from a lesson waits for an explicit submit and keeps current course evidence available", async () => {
	const writes: unknown[] = [];
	let course = ready;
	const ui = await mountPluginChrome({ activate() {} },
		<CoursePanel id={course.id} lesson={{ courseId: course.id }} question="What about adults?" close={() => {}} />, {
		fetch: async (_url, init) => {
			if (init?.body) {
				writes.push(JSON.parse(String(init.body)));
				course = { ...ready, status: "searching", activity: "Searching for adult samples" };
			}
			return Response.json({ course });
		},
	});
	try {
		const form = ui.document.querySelector('textarea[name="question"]')?.closest("form");
		assert.ok(form);
		assert.deepEqual(writes, []);
		const { act } = React;
		await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.deepEqual(writes, []);
		const confirm = Array.from(ui.document.querySelectorAll("button")).find(b => b.textContent === "Confirm search");
		assert.ok(confirm);
		await ui.click(confirm);
		assert.deepEqual(writes, [{ revision: 3, action: "expand", question: "What about adults?" }]);
		assert.match(ui.document.body.textContent!, /Searching for adult samples/);
		assert.match(ui.document.body.textContent!, /Stop/);
		assert.ok(ui.document.querySelector('a[href$="paper_1?v=1&page=6"]'));
	} finally { await ui.close(); }
});

test("an empty follow-up offers a new focus, keeps approved lessons and limits visible leads", async () => {
	const course: Course = { ...ready, status: "review", draft: { ...brief, checked: 5, papers: [],
		leads: Array.from({ length: 14 }, (_, i) => ({ title: "Lead " + i, doi: "10.1234/" + i })) } };
	const html = renderToStaticMarkup(<ReviewBrief course={course} submit={() => assert.fail()} />);
	assert.match(html, /No new verified papers/);
	assert.match(html, /5 checked/);
	assert.match(html, /Change the focus/);
	assert.match(html, /Keep current course/);
	assert.match(html, /Show all 14/);
	assert.doesNotMatch(html, /Approve changes|Lead 12/);
});

test("repeat search waits for explicit confirmation and allows cancellation", async () => {
	const writes: unknown[] = [];
	const course = { ...draft, draft: { ...brief, papers: [] } };
	const ui = await mountPluginChrome({ activate() {} }, <ReviewBrief course={course} submit={action => { writes.push(action); }} />);
	try {
		const form = ui.document.querySelector("form")!;
		const request = () => React.act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		const button = (label: string) => Array.from(ui.document.querySelectorAll("button")).find(b => b.textContent === label)!;
		await request();
		assert.match(ui.document.body.textContent!, /Check up to 6 papers.*Model charges/);
		await ui.click(button("Cancel"));
		await request();
		assert.deepEqual(writes, []);
		await ui.click(button("Confirm search"));
		assert.deepEqual(writes, [{ action: "retry", question: "", limit: 6 }]);
	} finally { await ui.close(); }
});

test("a search with no additions shows the earlier finding without claiming it is unanswered", () => {
	const course = { ...draft, reviewNote: "This search added no new verified papers. Your earlier findings are shown below.",
		draft: { ...brief, gaps: [{ title: "Recall after five weeks", stage: "coverage" as const, reason: "No new verified finding within this search limit" }] } };
	const html = renderToStaticMarkup(<ReviewBrief course={course} submit={() => assert.fail()} />);
	assert.match(html, /no new verified papers/);
	assert.match(html, /Better recall/);
	assert.doesNotMatch(html, /Still unanswered/);
});

test("starting a course requires confirmation before the first paid request", async () => {
	const writes: unknown[] = [];
	const ui = await mountPluginChrome({ activate() {} }, <ResearchCourses topic="Memory" disabled={false} />, {
		fetch: async (_url, init) => {
			if (!init?.body) return Response.json({ courses: [] });
			writes.push(JSON.parse(String(init.body)));
			return Response.json({ course: draft });
		},
	});
	try {
		await ui.click(ui.document.querySelector("button")!);
		const form = ui.document.querySelector("form")!;
		await React.act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.deepEqual(writes, []);
		const confirm = Array.from(ui.document.querySelectorAll("button")).find(b => b.textContent === "Confirm search");
		assert.ok(confirm);
		await ui.click(confirm);
		assert.deepEqual(writes, [{ goal: "Memory", limit: 20 }]);
	} finally { await ui.close(); }
});

test("a stopped run resumes only after confirmation", async () => {
	const writes: unknown[] = [];
	const course = { ...draft, status: "stopped" as const };
	const ui = await mountPluginChrome({ activate() {} }, <CoursePanel id={course.id} close={() => {}} />, {
		fetch: async (_url, init) => {
			if (init?.body) writes.push(JSON.parse(String(init.body)));
			return Response.json({ course });
		},
	});
	try {
		const button = (label: string) => Array.from(ui.document.querySelectorAll("button")).find(b => b.textContent === label)!;
		await ui.click(button("Retry"));
		assert.deepEqual(writes, []);
		await ui.click(button("Confirm retry"));
		assert.deepEqual(writes, [{ revision: 3, action: "retry" }]);
	} finally { await ui.close(); }
});

test("partial evidence provides a confirmed, targeted retry without a focus change", async () => {
	const writes: unknown[] = [];
	const course = { ...draft, draft: { ...brief, checkWarning: "OpenAlex was unavailable.", retryCount: 1 } };
	const ui = await mountPluginChrome({ activate() {} }, <ReviewBrief course={course} submit={action => { writes.push(action); }} />);
	try {
		const button = (label: string) => Array.from(ui.document.querySelectorAll("button")).find(b => b.textContent === label)!;
		assert.match(ui.document.body.textContent!, /Approving now ends the remaining checks/);
		await ui.click(button("Retry incomplete checks (1)"));
		assert.deepEqual(writes, []);
		assert.match(ui.document.body.textContent!, /Retry up to 1 paper.*Model charges/);
		await ui.click(button("Confirm retry"));
		assert.deepEqual(writes, [{ action: "retryChecks" }]);
	} finally { await ui.close(); }
});

test("saved title batches show access status, cost and confirmation before checking all eligible titles", async () => {
	const writes: unknown[] = [];
	const course: Course = { ...draft, costPerCheck: 0.1, draft: { ...brief, leads: [
		{ title: "Ready", doi: "10.1000/a", availability: "ready" }, { title: "Unknown", doi: "10.1000/b" },
		{ title: "Inaccessible", doi: "10.1000/c", availability: "unavailable" },
	] } };
	const ui = await mountPluginChrome({ activate() {} }, <ReviewBrief course={course} submit={action => { writes.push(action); }} />);
	try {
		const button = (label: string) => Array.from(ui.document.querySelectorAll("button")).find(b => b.textContent === label)!;
		assert.match(ui.document.body.textContent!, /No supported open copy/);
		await ui.click(button("Select all (2)"));
		assert.match(ui.document.body.textContent!, /\$0.20/);
		await ui.click(button("Check saved titles"));
		assert.deepEqual(writes, []);
		await ui.click(button("Confirm search"));
		assert.deepEqual(writes, [{ action: "checkLeads", limit: 2 }]);
	} finally { await ui.close(); }
});
