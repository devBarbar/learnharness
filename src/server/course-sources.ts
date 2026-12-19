import { parseHTML } from "linkedom";
import { z } from "zod";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";
import { safeFetch } from "../agent/tools/safe-fetch.ts";
import type { Passage } from "../core/contracts/research-course.ts";

const journals = [
	{ prefix: "10.1371/journal.pone.", slug: "plosone", issn: "1932-6203" },
	{ prefix: "10.1371/journal.pbio.", slug: "plosbiology", issn: "1545-7885" },
	{ prefix: "10.1371/journal.pmed.", slug: "plosmedicine", issn: "1549-1676" },
	{ prefix: "10.1371/journal.pcbi.", slug: "ploscompbiol", issn: "1553-7358" },
	{ prefix: "10.1371/journal.pgen.", slug: "plosgenetics", issn: "1553-7404" },
	{ prefix: "10.3389/fpsyg.", slug: "psychology", issn: "1664-1078" },
	{ prefix: "10.3389/feduc.", slug: "education", issn: "2504-284X" },
	{ prefix: "10.3389/fnins.", slug: "neuroscience", issn: "1662-453X" },
	{ prefix: "10.3389/fnhum.", slug: "human-neuroscience", issn: "1662-5161" },
	{ prefix: "10.3389/fpubh.", slug: "public-health", issn: "2296-2565" },
];

export const canonicalDoi = (value: string) => value.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "");
function journalFor(doi: string) {
	return journals.find(j => doi.startsWith(j.prefix) && /^\d+(?:\.\d+)?$/.test(doi.slice(j.prefix.length)));
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const fold = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\d]/gu, "");
const mb = 1024 * 1024;

async function download(url: string, type: string, cap: number, signal: AbortSignal) {
	signal.throwIfAborted();
	const response = await safeFetch(url, {
		headers: { Accept: type, "User-Agent": "LearningHarness/1.0 (academic literature reader)" },
		signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
	});
	const reader = response.body?.getReader();
	try {
		if (!response.ok || !reader) throw new Error(new URL(url).hostname + " returned HTTP " + response.status);
		if (!response.headers.get("content-type")?.toLowerCase().includes(type)) throw new Error("Expected " + type);
		if (Number(response.headers.get("content-length")) > cap) throw new Error("Download too large");
		const chunks: Uint8Array[] = [];
		let size = 0;
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > cap) throw new Error("Download too large");
			chunks.push(value);
		}
		return Buffer.concat(chunks);
	} finally {
		await reader?.cancel().catch(() => {});
	}
}

async function metadata(url: string, signal: AbortSignal) {
	return JSON.parse((await download(url, "application/json", 3 * mb, signal)).toString("utf8")) as unknown;
}

export interface Candidate { doi: string; title: string }
const work = z.object({ doi: z.string().nullable(), title: z.string().nullable(), type: z.string(), is_retracted: z.boolean() });
const plos = z.object({ response: z.object({ docs: z.array(z.object({ id: z.string(), title: z.string() })) }) });

export async function discover(query: string, signal: AbortSignal): Promise<{ source: string; candidates: Candidate[] }> {
	const params = new URLSearchParams({
		filter: "primary_location.source.issn:" + journals.map(j => j.issn).join("|") + ",is_retracted:false",
		"search.title_and_abstract": query, select: "doi,title,type,is_retracted", per_page: "20",
	});
	let source = "OpenAlex";
	try {
		const data = await metadata("https://api.openalex.org/works?" + params, signal);
		const { results } = z.object({ results: z.array(work) }).parse(data);
		const candidates = results.flatMap(row => {
			const doi = canonicalDoi(row.doi ?? "");
			return !row.is_retracted && row.title && ["article", "review"].includes(row.type) && journalFor(doi)
				? [{ doi, title: row.title }] : [];
		});
		if (candidates.length) return { source, candidates };
		source = "OpenAlex empty, PLOS fallback";
	} catch {
		signal.throwIfAborted();
		source = "OpenAlex unavailable, PLOS fallback";
	}
	const terms = query.match(/[\p{L}\d]+/gu)?.map(term => '"' + term + '"').join(" AND ");
	if (!terms) throw new Error("Empty search terms");
	const fallback = new URLSearchParams({ q: "title:(" + terms + ") OR abstract:(" + terms + ")", fl: "id,title", wt: "json", rows: "20" });
	const data = plos.parse(await metadata("https://api.plos.org/search?" + fallback, signal));
	const candidates = data.response.docs.map(row => ({ doi: canonicalDoi(row.id), title: row.title })).filter(row => journalFor(row.doi));
	return { source, candidates };
}

const registration = z.object({ message: z.object({
	DOI: z.string(), type: z.literal("journal-article"), ISSN: z.array(z.string()), title: z.array(z.string()),
	published: z.object({ "date-parts": z.array(z.array(z.number())) }),
	"updated-by": z.array(z.object({ type: z.string() })).optional(),
	"update-to": z.array(z.unknown()).optional(),
	reference: z.array(z.object({ DOI: z.string().optional(), "article-title": z.string().optional() })).optional(),
}) });

function htmlSections(document: Document, frontiers: boolean): Passage[] {
	document.querySelectorAll("script,style,noscript,iframe,[hidden]").forEach(node => node.remove());
	const sections: Passage[] = [];
	const selector = frontiers ? '.ArticleContent div[id^="h"] > h2' : ".article-body .section.toc-section > h2";
	for (const heading of document.querySelectorAll(selector)) {
		const label = clean(heading.textContent ?? "");
		if (!label || /^(abstract|references|supporting information|acknowledgments|conflict of interest)/i.test(label)) continue;
		const paragraphs = [...heading.parentElement!.querySelectorAll("p")].map(p => clean(p.textContent ?? "")).filter(Boolean);
		if (paragraphs.length) sections.push({ page: sections.length + 1, label, text: paragraphs.map((p, i) => "¶" + (i + 1) + " " + p).join("\n\n") });
	}
	if (sections.length < 2 || sections.reduce((n, p) => n + p.text.length, 0) < 1500) throw new Error("No readable full text");
	return sections;
}

export async function obtainPaper(candidate: Candidate, signal: AbortSignal) {
	const { doi } = candidate;
	const entry = journalFor(doi);
	if (!entry) throw new Error("No verified review policy for this journal");
	const data = await metadata("https://api.crossref.org/works/" + doi, signal);
	const record = registration.safeParse(data);
	if (!record.success) throw new Error("Unresolved Crossref publication status");
	const m = record.data.message;
	const year = m.published["date-parts"][0]?.[0];
	if (!year || canonicalDoi(m.DOI) !== doi || !m.ISSN.includes(entry.issn)) throw new Error("Crossref identity mismatch");
	if (m["updated-by"]?.length || m["update-to"]?.length) throw new Error("Crossref publication notice: " + (m["updated-by"]?.[0]?.type ?? "update"));
	const frontiers = doi.startsWith("10.3389/");
	const base = frontiers ? "https://www.frontiersin.org/journals/" + entry.slug : "https://journals.plos.org/" + entry.slug;
	const url = frontiers ? base + "/articles/" + doi + "/full" : base + "/article?id=" + doi;
	const policy = base + (frontiers ? "/for-authors/article-types" : "/s/editorial-and-peer-review-process");
	const html = await download(url, "text/html", 8 * mb, signal);
	const { document } = parseHTML(html.toString("utf8"));
	const meta = (name: string) => clean(document.querySelector('meta[name="citation_' + name + '"]')?.getAttribute("content") ?? "");
	const articleType = meta("article_type");
	const title = meta("title");
	const journal = meta("journal_title");
	if (!journal || !title || canonicalDoi(meta("doi")) !== doi || fold(title) !== fold(m.title[0] ?? "") ||
		fold(title) !== fold(candidate.title)) throw new Error("Publisher identity mismatch");
	if (document.querySelector('.amendment,[class*="Retraction"],[class*="Corrigendum"]') ||
		/^(retraction|withdrawn|correction|corrigendum|expression of concern|study protocol)\b/i.test(title)) throw new Error("Publisher notice or protocol");
	const reviewed = frontiers
		? /reviewed by/i.test(document.querySelector(".EditorReviewers")?.textContent ?? "") && meta("fulltext_world_readable") === "yes"
		: document.getElementById("peerReviewed")?.textContent?.trim() === "Peer-reviewed" && document.getElementById("licenseShort")?.textContent?.trim() === "Open Access";
	if (!reviewed || !/^(Research Article|Original Research|Brief Research Report|Review|Mini Review|Systematic Review|Meta-Analysis)$/i.test(articleType)) {
		throw new Error("Peer review, article type or open access unconfirmed");
	}
	const reviewEvidence = journal + " · " + articleType + " · publisher peer review and open access confirmed at " + url +
		" · " + policy + " · no publisher or Crossref/Retraction Watch notice found";
	const pdf = frontiers ? base + "/articles/" + doi + "/pdf" : base + "/article/file?id=" + doi + "&type=printable";
	const info = { title, doi, year, journal, reviewEvidence, accessed: new Date().toISOString() };
	const references = (m.reference ?? []).flatMap(ref => {
		const doi = canonicalDoi(ref.DOI ?? "");
		return journalFor(doi) && ref["article-title"] ? [{ doi, title: ref["article-title"] }] : [];
	});
	let bytes: Uint8Array | undefined;
	try {
		bytes = await download(pdf, "application/pdf", 25 * mb, signal);
	} catch {
		signal.throwIfAborted();
	}
	if (bytes) {
		const result = await convertPdf(new Uint8Array(bytes), 100, { signal });
		if (result.kind !== "converted") throw new Error("Unreadable PDF or more than 100 pages");
		const passages = result.pages.flatMap(p => p.kind === "text" ? [{ page: p.number, text: clean(p.markdown) }] : []);
		const cover = passages.find(p => p.page === 1)?.text ?? "";
		if (!cover.toLowerCase().replace(/\s/g, "").includes(doi) || !fold(cover).includes(fold(title))) throw new Error("PDF title or DOI mismatch");
		if (passages.reduce((n, p) => n + p.text.length, 0) < 1500) throw new Error("No readable full text");
		return { info: { ...info, url: pdf, format: "pdf" as const }, bytes, passages, references };
	}
	return { info: { ...info, url, format: "html" as const }, bytes: html, passages: htmlSections(document, frontiers), references };
}
