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
		if (url.includes("europepmc")) return Response.json({ resultList: { result: [] } });
		if (url.includes("api.crossref.org/works?")) return Response.json({ message: { items: [] } });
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
	assert.ok(!retry.gaps.some(g => g.stage === "coverage"));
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
	assert.ok(!requests.some(u => u.includes("api.crossref.org/works/")));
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

test("an invalid checker response gets one retry, never implicit approval", async () => {
	publisher();
	const prefix = [plan, { indices: [1, 888] }, reading, { supported: true }];
	const invalid = await runCourseResearch(input([...prefix, {}]));
	assert.equal(invalid.papers.length, 0);
	assert.equal(invalid.gaps[0]?.stage, "verification");
	const recovered = await runCourseResearch({ ...input([...prefix, check, comparison]), directory: join(directory, "recovery") });
	assert.equal(recovered.papers.length, 1);
	const rejected = await runCourseResearch(input([...prefix, { supported: false, reason: "Wrong sample" }, check]));
	assert.equal(rejected.papers.length, 0);
	assert.equal(rejected.gaps[0]?.reason, "Wrong sample");
});

test("broad search keeps distinct leads, prefers PMC, and tolerates a failed index", async () => {
	const doi = "10.1234/valid";
	safeFetchOverride.current = async url => {
		if (url.includes("openalex")) return Response.json({ results: [{ doi, title: "Result", type: "article", is_retracted: false }] });
		if (url.includes("europepmc")) return Response.json({ resultList: { result: [
			{ doi: doi.toUpperCase(), source: "MED", title: "Result", pmcid: "PMC12", isOpenAccess: "Y" },
			{ doi: "10.1234/bad", source: "MED", title: "Study", pmcid: "PMC13", pubType: "retracted publication", isOpenAccess: "Y" },
		] } });
		if (url.includes("crossref")) return Response.json({ message: { items: [
			{ DOI: "10.5678/updated", title: ["Updated title"], "updated-by": [{ type: "retraction" }] },
			{ DOI: "10.5678/notice", title: [" <i>Retraction</i>: study"] },
			{ DOI: "https://doi.org/10.5678/other", title: ["Other title"] }, { DOI: "10.1234/abc/../bad", title: ["Unsafe"] },
		] } });
		return new Response(null, { status: 503 });
	};
	const found = await discover("test search", new AbortController().signal);
	assert.deepEqual(found.unavailable, ["PLOS"]);
	assert.deepEqual(found.candidates, [{ title: "Result", doi, pmcid: "PMC12" }, { doi: "10.5678/other", title: "Other title" }]);
	const brief = await runCourseResearch(input([plan, { indices: [1] }]));
	assert.equal(brief.papers.length, 0);
	assert.deepEqual(brief.leads, [{ doi: "10.5678/other", title: "Other title" }]);
});

test("PMC full text needs matching publication, latest version, open licence, and journal review checks", async () => {
	const candidate = { doi: "10.1234/example", pmcid: "PMC42", title: "Full study" };
	const { doi, pmcid, title } = candidate;
	const signal = new AbortController().signal;
	let fault = "";
	safeFetchOverride.current = async url => {
		if (url.includes("crossref")) return Response.json({ message: {
			DOI: doi, ISSN: ["1234-5678"], title: ["<i>Full</i>"], subtitle: ["study"], type: "journal-article", published: { "date-parts": [[2024]] },
		} });
		if (url.includes("openalex") && fault === "blip") {
			fault = "";
			return new Response(null, { status: 503 });
		}
		if (url.includes("openalex") && fault === "unindexed") return new Response(null, { status: 404 });
		if (url.includes("openalex")) return Response.json({ doi, is_retracted: false, type: "article", primary_location: {
			source: { display_name: "New journal", issn: ["1234-5678"], is_in_doaj: fault !== "journal" },
		} });
		if (url.includes("list-type")) return new Response("<List><IsTruncated>" + (fault === "truncated") + "</IsTruncated><CommonPrefixes><Prefix>PMC42.1/</Prefix><Prefix>PMC42.2/</Prefix></CommonPrefixes></List>", { headers: { "content-type": "application/xml" } });
		assert.match(url, /PMC42\.2\/PMC42\.2/);
		const headers = { "content-type": "binary/octet-stream" };
		if (url.endsWith(".json")) return new Response(JSON.stringify({ pmcid, doi: fault === "malformed" ? null : doi, title, version: 2,
			is_pmc_openaccess: fault !== "closed", is_manuscript: false, is_historical_ocr: false, is_retracted: fault === "retracted" }), { headers });
		if (fault === "empty") return new Response("", { headers });
		return new Response('<article article-type="research-article"><front><journal-meta><issn>1234-5678</issn></journal-meta><article-meta>' +
			'<article-id pub-id-type="doi">' + (fault === "identity" ? "10.1234/other" : doi) + '</article-id><article-id pub-id-type="pmcid-ver">PMC42.2</article-id>' +
			'<title-group><article-title>Full</article-title><subtitle>study</subtitle></title-group><history><date date-type="accepted">2024</date></history></article-meta></front>' +
			'<body><sec><title>Methods</title><p>' + "Randomized. ".repeat(170) + '</p></sec><sec><title>Results</title><p>' + quote + '</p></sec></body></article>', { headers });
	};
	const result = await obtainPaper(candidate, signal);
	assert.equal(result.info.format, "xml");
	assert.equal(result.passages[1]?.text, quote);
	const paper = savePaper(directory, { ...result.info, ...reading, kind: "study" }, result.bytes, result.passages);
	const split = result.passages.map(p => ({ ...p, text: p.text.replace("more facts", "more\n\nfacts") }));
	assert.doesNotThrow(() => savePaper(directory, { ...result.info, ...reading, kind: "study" }, result.bytes, split));
	assert.deepEqual(readPassages(directory, paper), result.passages);
	fault = "blip";
	assert.equal((await obtainPaper(candidate, signal)).info.format, "xml");
	fault = "unindexed";
	await assert.rejects(obtainPaper(candidate, signal), /no record for this DOI/);
	fault = "empty";
	await assert.rejects(obtainPaper(candidate, signal), /Archive article identity, type or acceptance unconfirmed/);
	fault = "malformed";
	await assert.rejects(obtainPaper(candidate, signal), /Archive identity, access or publication status unconfirmed/);
	for (fault of ["closed", "identity", "retracted", "journal", "truncated"]) await assert.rejects(obtainPaper(candidate, signal));
});

test("an unchanged empty search prioritizes the legacy failed check even when not reselected", async () => {
	publisher();
	const run = input([plan, { indices: [] }, reading, check, comparison]);
	const brief = await runCourseResearch({ ...run, directory: join(directory, "legacy-retry"),
		retryGaps: [{ title: study.title, url: "https://doi.org/" + study.doi, reason: "Invalid independent evidence checker response" }] });
	assert.equal(brief.papers[0]?.doi, study.doi);
	assert.equal(brief.checked, 1);
});

test("OpenAlex can locate archive articles on its own and preserves ordinary titles about correction", async () => {
	safeFetchOverride.current = async url => {
		if (url.includes("openalex")) return Response.json({ results: [
			{ doi: "10.1234/learn", title: "Error correction in learning", type: "article", is_retracted: false,
				ids: { pmcid: "https://www.ncbi.nlm.nih.gov/pmc/articles/42" } },
			{ doi: "10.1234/feedback", title: "Correction of errors in learning", type: "article", is_retracted: false },
			{ doi: "10.1234/notice", title: "Correction: Error correction in learning", type: "article", is_retracted: false },
		] });
		if (url.includes("api.plos")) return Response.json({ response: { docs: [{ id: study.doi + "/title", title: "Section" }] } });
		return new Response(null, { status: 503 });
	};
	const found = await discover("correction learning", new AbortController().signal);
	assert.deepEqual(found.candidates, [{ doi: "10.1234/learn", title: "Error correction in learning", pmcid: "PMC42" },
		{ doi: "10.1234/feedback", title: "Correction of errors in learning" }]);
});

test("repeated checker failures and permanent access errors stop consuming slots", async () => {
	const requests = publisher();
	const failed: Brief["gaps"] = [
		{ title: study.title, url: "https://doi.org/" + study.doi, stage: "verification", reason: "Missing quote" },
		{ title: review.title, url: "https://doi.org/" + review.doi, stage: "access", reason: "Crossref identity mismatch" },
	];
	const result = await runCourseResearch({ ...input([plan, { indices: [] }, reading, {}, {}]), retryGaps: failed });
	assert.equal(result.checked, 1);
	const second = result.gaps.find(g => g.stage === "verification")!;
	assert.equal(second.attempts, 2);
	requests.length = 0;
	const next = await runCourseResearch({ ...input([plan]), retryGaps: [second, failed[1]!] });
	assert.equal(next.checked, 0);
	assert.ok(!requests.some(url => url.includes("/works/") || url.includes("journals.plos.org")));
});

test("live discovery reaches each index and retrieves an open PMC publication", { skip: process.env.LH_LIVE_PAPERS !== "1" }, async () => {
	const signal = AbortSignal.timeout(90_000);
	const result = await discover("retrieval practice memory", signal);
	assert.deepEqual(result.unavailable, [], result.source);
	for (const name of ["OpenAlex", "Europe PMC", "PLOS", "Crossref"]) {
		assert.match(result.source, new RegExp(name + " [1-9]"), result.source);
	}
	assert.ok(result.candidates.some(p => p.pmcid));
	// Pin the archive fixture independently of the changing search ranking.
	const paper = await obtainPaper({
		doi: "10.1186/s12888-025-06530-y", pmcid: "PMC11889829",
		title: "Effects of transcranial direct current stimulation combined with retrieval practice on semantic memory in patients with schizophrenia.",
	}, signal);
	assert.equal(paper.info.format, "xml");
	assert.equal(paper.info.doi, "10.1186/s12888-025-06530-y");
	assert.ok(paper.passages.length >= 2);
	assert.match(paper.info.reviewEvidence, /DOAJ/);
});

test("a Crossref 503 retries before the selected paper and uses just one slot", async () => {
	publisher();
	const result = await runCourseResearch({ ...input([plan, { indices: [0] }, reading, check, comparison]),
		directory: join(directory, "temporary-retry"), limit: 1,
		retryGaps: [{ title: study.title, stage: "access", reason: "api.crossref.org returned HTTP 503", url: "https://doi.org/" + study.doi }] });
	assert.deepEqual(result.papers.map(p => p.doi), [study.doi]);
	assert.equal(result.checked, 1);
});

test("retrying incomplete checks skips discovery and references, marking checkpoints before synthesis", async () => {
	const requests = publisher();
	const run = input([{ ...reading, kind: "review" }, check, comparison]);
	const progress: string[] = [];
	const result = await runCourseResearch({ ...run, checksOnly: true, activity: s => progress.push(s), directory: join(directory, "checks-only"),
		retryGaps: [{ title: review.title, url: "https://doi.org/" + review.doi, stage: "verification", reason: "Missing quote" }] });
	assert.deepEqual(result.papers.map(p => p.doi), [review.doi]);
	assert.ok(progress.some(s => s.startsWith("Retrying check 1 of 1")));
	assert.equal(result.checked, 1);
	assert.ok(!requests.some(url => url.includes("api.plos") || url.includes("europepmc") || url.includes("works?") || url.includes(study.doi)));
	assert.ok(run.checkpoints.some(b => b.papers.length && b.gaps.some(g => g.stage === "comparison")));
	assert.ok(!result.gaps.some(g => g.stage === "comparison"));
});

test("an interrupted comparison resumes even when there are no new papers", async () => {
	publisher();
	const initial = await runCourseResearch({ ...input([plan, { indices: [1] }, reading, check, comparison]),
		directory: join(directory, "resume-comparison") });
	const result = await runCourseResearch({ ...input([comparison], initial.papers), checksOnly: true,
		retryGaps: [{ title: "Comparison pending", stage: "comparison", reason: "New papers have not been compared yet." }] });
	assert.equal(result.checked, 0);
	assert.equal(result.summary, comparison.summary);
	assert.ok(!result.gaps.some(g => g.stage === "comparison"));
});

test("one unavailable journal service leaves the remaining archive attempts untouched", async () => {
	let lookups = 0;
	safeFetchOverride.current = async url => {
		if (url.includes("crossref")) return Response.json({ message: { DOI: "10.1234/first", type: "journal-article",
			ISSN: ["1234-5678"], title: ["Study"], published: { "date-parts": [[2023]] } } });
		assert.match(url, /openalex/);
		lookups++;
		return new Response(null, { status: 503 });
	};
	const result = await runCourseResearch({ ...input([]), checksOnly: true, retryGaps: ["first", "second"].map((id, i) => ({
		title: "Study", stage: "access", reason: "HTTP 503", url: "https://doi.org/10.1234/" + id, pmcid: "PMC" + (i + 1),
	})) });
	assert.equal(lookups, 2);
	assert.equal(result.checked, 0);
	assert.deepEqual(result.gaps.map(g => [g.stage, g.attempts]), [["deferred", 1], ["deferred", 1]]);
});

test("an outage queues new archive selections for direct recovery without counting them as checked", async () => {
	const lookedUp: string[] = [];
	let offline = true;
	safeFetchOverride.current = async url => {
		if (url.includes("openalex.org/works?")) return Response.json({ results: ["first", "second", ...Array.from({ length: 58 }, (_, i) => "other" + i)].map((id, i) => ({
			doi: "10.1234/" + id, title: "Study " + id, type: "article", is_retracted: false, ids: { pmcid: "PMC" + (i + 1) },
		})) });
		if (url.includes("crossref.org/works/")) {
			const id = url.includes("second") ? "second" : "first";
			return Response.json({ message: { DOI: "10.1234/" + id, type: "journal-article",
				ISSN: ["1234-5678"], title: ["Study " + id], published: { "date-parts": [[2023]] } } });
		}
		if (url.includes("openalex.org/works/")) {
			lookedUp.push(url.includes("second") ? "second" : "first");
			return new Response(null, { status: offline ? 503 : 404 });
		}
		return new Response(null, { status: 503 });
	};
	const run = input([plan, { indices: Array.from({ length: 60 }, (_, i) => i) }]);
	const initial = await runCourseResearch(run);
	assert.equal(initial.checked, 0);
	assert.equal(initial.leads?.length, 58);
	assert.equal(initial.leads?.[0]?.doi, "10.1234/other0");
	const waiting = initial.gaps.filter(g => g.stage === "deferred");
	assert.equal(waiting.length, 2);
	assert.equal(waiting[0]?.attempts, 0);
	assert.equal(waiting[1]?.pmcid, "PMC2");
	assert.equal(waiting[0]?.question, goal);
	assert.deepEqual(lookedUp, ["first", "first"]);
	const again = await runCourseResearch({ ...input([plan, { indices: Array.from({ length: 60 }, (_, i) => i) }]), retryGaps: initial.gaps });
	assert.deepEqual(again.gaps, waiting);
	assert.deepEqual(again.leads, initial.leads);
	lookedUp.length = 0;
	offline = false;
	const next = await runCourseResearch({ ...input([]), checksOnly: true, retryGaps: initial.gaps });
	assert.deepEqual(lookedUp, ["first", "second"]);
	assert.equal(next.checked, 2);
	assert.deepEqual(next.gaps.map(g => g.attempts), [1, 1]);
});

test("saved titles skip discovery, distinguish no open copy, and independently recheck a narrower claim", async () => {
	const requests = publisher();
	const unknown = { title: "Other", doi: "10.1234/other" };
	const answers = [{ ...reading, finding: "Practice caused progress." }, { supported: false, reason: "Causality", correctedFinding: quote }];
	const brief = await runCourseResearch({ ...input([...answers, check, comparison]), directory: join(directory, "saved-titles"), checksOnly: true, leadChecks: [study, unknown] });
	assert.equal(brief.papers[0]?.finding, quote, JSON.stringify(brief.gaps));
	assert.equal(brief.checked, 1);
	assert.deepEqual(brief.leads, [{ ...unknown, availability: "unavailable" }]);
	assert.ok(requests.some(url => url.includes("europepmc") && decodeURIComponent(url).includes(unknown.doi)));
	assert.equal(requests.some(url => url.includes("api.plos") || url.includes("api.openalex")), false);
	const rejected = await runCourseResearch({ ...input([...answers, { supported: false, reason: "Still unsupported" }]), checksOnly: true, leadChecks: [study] });
	assert.equal(rejected.papers.length, 0);
	assert.equal(rejected.gaps[0]?.reason, "Still unsupported");
});

test("PLOS broadens empty long searches and older DOI records resolve only to matching open copies", async () => {
	const calls: string[] = [];
	safeFetchOverride.current = async url => {
		if (url.includes("europepmc")) return Response.json({ resultList: { result: [
			{ source: "MED", doi: "10.1234/open", pmcid: "PMC12", isOpenAccess: "Y" },
			{ source: "MED", doi: "10.1234/closed", pmcid: "PMC13", isOpenAccess: "N" },
		] } });
		if (url.includes("api.plos")) {
			calls.push(new URL(url).searchParams.get("q")!);
			return Response.json({ response: { docs: calls.length > 1 ? [{ id: study.doi, title: study.title }] : [] } });
		}
		throw new Error("offline");
	};
	const found = await discover("sleep memory recall university students", new AbortController().signal);
	assert.ok(found.candidates.some(p => p.doi === study.doi));
	assert.equal(calls.length, 2);
	assert.doesNotMatch(calls[1]!, /university/);
	const { resolveArchiveIds } = await import("../src/server/course-sources.ts");
	const ids = await resolveArchiveIds(["open", "closed"].map(p => ({ title: p, doi: "10.1234/" + p })), new AbortController().signal);
	assert.deepEqual([...ids], [["10.1234/open", "PMC12"]]);
});
