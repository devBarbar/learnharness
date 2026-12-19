import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { execFileSync } from "node:child_process";
import { tinyPdf } from "./helpers/tiny-pdf.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Brief, Paper } from "../src/core/contracts/research-course.ts";
import { readOriginal, readPassages, savePaper } from "../src/store/course-papers.ts";

const directory = mkdtempSync(join(tmpdir(), "course-papers-"));
const previous = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = directory;
const { runCourseResearch } = await import("../src/server/course-research.ts");
const { discover, obtainPaper } = await import("../src/server/course-sources.ts");
const { safeFetchOverride } = await import("../src/agent/tools/safe-fetch.ts");
after(() => {
	if (previous === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = previous;
	rmSync(directory, { recursive: true, force: true });
});
afterEach(() => { safeFetchOverride.current = undefined; });

const study = { title: "School experiment", doi: "10.1371/journal.pone.0100001" };
const review = { title: "Practice review", doi: "10.1371/journal.pone.0100002" };
const quote = "Children remembered more facts at five weeks.";
const goal = "How long do children remember?";
const plan = { questions: [{ question: goal, study: "retrieval practice", challenge: "retrieval replication", review: "retrieval review" }] };
const reading = { kind: "study", population: "children", design: "experiment", limitations: "same test", finding: quote, page: 2, quote };
const check = { supported: true, reason: "matches" };
const comparison = { summary: "Children retained more.", conflicts: ["Different follow-up results"], gaps: ["Adults not studied"] };

function input(responses: unknown[], existing: Paper[] = []) {
	const fake = createFauxCore({ tokenSize: { min: 128, max: 128 } });
	fake.setResponses(responses.map(r => fauxAssistantMessage(JSON.stringify(r))));
	const controller = new AbortController();
	const checkpoints: Brief[] = [];
	const usage: number[] = [];
	return {
		goal, limit: 2, existing, signal: controller.signal, controller, directory, fake, checkpoints, usageLog: usage,
		engine: { model: fake.getModel(), streamFn: fake.streamSimple },
		usage: () => { usage.push(1); }, checkpoint: (b: Brief) => { checkpoints.push(b); }, activity: () => {},
	};
}

function publisher(fault = "") {
	const requests: string[] = [];
	safeFetchOverride.current = async url => {
		requests.push(url);
		if (url.includes("api.openalex")) return fault === "fallback" ? new Response(null, { status: 429 }) :
			Response.json({ results: [review, study, study].map(p => ({ ...p, doi: "https://doi.org/" + p.doi.toUpperCase(), is_retracted: false, type: "article" })) });
		if (url.includes("api.plos")) return Response.json({ response: { docs: [{ id: study.doi, title: study.title }] } });
		const p = url.includes(review.doi) ? review : study;
		if (url.includes("api.crossref")) return Response.json({ message: {
			DOI: p.doi, type: "journal-article", ISSN: ["1932-6203"], title: [p.title], published: { "date-parts": [[2023]] },
			"updated-by": fault === "retracted" ? [{ type: "retraction", source: "retraction-watch" }] : [],
			reference: p === review ? [{ DOI: study.doi, "article-title": study.title }] : [],
		} });
		if (url.includes("type=printable") && fault === "scan") return new Response(tinyPdf([{ image: true }]), { headers: { "content-type": "application/pdf" } });
		if (url.includes("type=printable")) return fault === "broken" ?
			new Response("broken file", { headers: { "content-type": "application/pdf" } }) : new Response(null, { status: 404 });
		const meta = { title: p.title, doi: fault === "swapped" ? review.doi : p.doi, journal_title: "PLOS ONE", article_type: "Research Article" };
		const page = Object.entries(meta).map(([name, value]) => '<meta name="citation_' + name + '" content="' + value + '">').join("") +
			'<p id="peerReviewed">' + (fault === "unreviewed" ? "" : "Peer-reviewed") + '</p><p id="licenseShort">Open Access</p>' +
			(fault === "corrected" ? '<div class="amendment">Correction</div>' : "") +
			'<section class="article-body"><div class="section toc-section"><h2>Methods</h2><p>' + "Random assignment. ".repeat(100) +
			'</p></div><div class="section toc-section"><h2>Results</h2><p>' + quote + '</p></div></section>';
		return new Response(fault === "login" ? "<html>Sign in</html>" : page, { headers: { "content-type": "text/html" } });
	};
	return requests;
}

test("overlapping searches download each DOI once, record overlap, preserve evidence and skip approved papers on retry", async () => {
	const requests = publisher();
	const run = input([plan, { indices: [0, 1, 0] }, { ...reading, kind: "review" }, check, reading, check, comparison]);
	const brief = await runCourseResearch(run);
	assert.equal(brief.papers.length, 2, JSON.stringify(brief.gaps));
	assert.equal(requests.filter(u => u.includes("type=printable")).length, 2);
	assert.ok(brief.searches.some(s => s.includes("overlap")));
	assert.deepEqual(brief.conflicts, comparison.conflicts);
	assert.ok(brief.gaps.some(g => g.reason === comparison.gaps[0]));
	assert.equal(run.usageLog.length, 7);
	assert.equal(run.checkpoints[1]?.papers.length, 1);
	const saved = brief.papers[0]!;
	assert.equal(saved.format, "html");
	assert.ok(readPassages(directory, saved).find(p => p.page === 2)?.text.includes(quote));
	assert.match(Buffer.from(readOriginal(directory, saved)).toString(), /Research Article/);
	const retry = await runCourseResearch(input([plan], brief.papers));
	assert.equal(retry.papers.length, 0);
	assert.equal(requests.filter(u => u.includes("type=printable")).length, 2);
	assert.throws(() => readOriginal(directory, { ...saved, id: "../outside" }));
	assert.throws(() => readOriginal(directory, { ...saved, doi: "other" }));
	writeFileSync(join(directory, saved.id, "passages.json"), "[]");
	assert.throws(() => readOriginal(directory, saved));
	const other = brief.papers[1]!;
	writeFileSync(join(directory, other.id, "original.html"), "changed");
	assert.throws(() => readPassages(directory, other));
});

test("parallel questions share searches, skip exclusions and save overlapping results once", async () => {
	const requests = publisher();
	const questions = [goal, "What happened at week five?", "Could the first test explain it?"].map((question, index) => ({
		...plan.questions[0]!, question, study: "retrieval " + index,
	}));
	let active = 0;
	let peak = 0;
	const respond = safeFetchOverride.current!;
	safeFetchOverride.current = async (url, init) => {
		if (!url.includes("api.openalex")) return respond(url, init);
		peak = Math.max(peak, ++active);
		await Promise.resolve();
		active--;
		return respond(url, init);
	};
	const run = input([{ questions }, ...questions.map(() => ({ indices: [0] })), reading, check, comparison]);
	const brief = await runCourseResearch({ ...run, directory: join(directory, "concurrent"), excludedDois: [review.doi.toUpperCase()] });
	assert.equal(peak, 3);
	assert.equal(requests.filter(u => u.includes("api.openalex")).length, 5);
	assert.equal(requests.filter(u => u.includes("type=printable")).length, 1);
	assert.ok(!requests.some(u => u.includes(review.doi)));
	assert.deepEqual(brief.papers.map(p => p.doi), [study.doi]);
});

test("cancel after selection prevents new model requests and downloads", async () => {
	const requests = publisher();
	const run = input([plan, { indices: [0] }]);
	run.checkpoint = () => run.controller.abort();
	await assert.rejects(runCourseResearch(run), { name: "AbortError" });
	assert.equal(run.fake.state.callCount, 2);
	assert.ok(!requests.some(u => u.includes("api.crossref")));
});

test("a missing quote or negative second reading excludes the paper", async () => {
	publisher();
	const run = input([plan, { indices: [0, 1] }, { ...reading, page: 77 }, reading, { supported: false, reason: "population mismatch" }]);
	const brief = await runCourseResearch(run);
	assert.equal(brief.papers.length, 0);
	assert.ok(brief.gaps.some(g => g.reason.includes("quote")));
	assert.ok(brief.gaps.some(g => g.reason.includes("population mismatch")));
});

test("PLOS search remains available when OpenAlex is rate limited", async () => {
	publisher("fallback");
	assert.deepEqual((await discover("learning", new AbortController().signal)).candidates, [study]);
});

for (const fault of ["retracted", "corrected", "swapped", "unreviewed", "login", "broken", "scan"]) {
	test("rejects " + fault + " content before publication", async () => {
		publisher(fault);
		await assert.rejects(obtainPaper(study, new AbortController().signal));
	});
}

test("live PLOS paper and Frontiers review retain original pages in a fresh reader", { skip: process.env.LH_LIVE_PAPERS !== "1" }, async () => {
	const signal = new AbortController().signal;
	const { candidates } = await discover("retrieval practice mind mapping", signal);
	const example = candidates.find(c => c.doi === "10.1371/journal.pone.0078976");
	assert.ok(example);
	const { info, bytes, passages } = await obtainPaper(example, signal);
	assert.equal(info.format, "pdf");
	const paper = savePaper(directory, {
		...info, page: 5, quote: "Figure 2. Percentage of facts recalled", kind: "study", population: "children",
		design: "experiment", finding: "Recall at one and five weeks", limitations: "Repeated test",
	}, bytes, passages);
	const script = [
		'import { readPassages } from "../src/store/course-papers.ts";',
		'import { readFileSync } from "node:fs";',
		'const { directory, paper } = JSON.parse(readFileSync(0, "utf8"));',
		'console.log(JSON.stringify(readPassages(directory, paper).filter(p => [5,6].includes(p.page)).map(p => p.text)));',
	].join("\n");
	const [figure, limitation] = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
		cwd: new URL(".", import.meta.url), input: JSON.stringify({ directory, paper }), encoding: "utf8",
	}));
	assert.match(figure, /Figure 2\. Percentage of facts recalled/);
	assert.match(limitation, /short-term test may thus have acted as retrieval practice/);
	const frontiers = await obtainPaper({
		doi: "10.3389/fpsyg.2014.00286", title: "Retrieval practice enhances new learning: the forward effect of testing",
	}, signal);
	assert.match(frontiers.info.reviewEvidence, /Mini Review/);
	assert.equal(frontiers.info.format, "pdf");
});
