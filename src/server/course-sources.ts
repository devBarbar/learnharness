import { setTimeout as delay } from "node:timers/promises";
import { DOMParser, parseHTML } from "linkedom";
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
export function journalFor(doi: string) {
	return journals.find(j => doi.startsWith(j.prefix) && /^\d+(?:\.\d+)?$/.test(doi.slice(j.prefix.length)));
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
function plainTitle(value: string) {
	if (!/<\/?[a-z][\w:-]*(?:\s+[^>]*)?>|&(?:#\d+|#x[\da-f]+|[a-z]+);/i.test(value)) return value;
	return parseHTML("<html><body>" + value + "</body></html>").document.body.textContent ?? "";
}
const fold = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\d]/gu, "");
function sameTitle(expected: string, title: string, subtitle = "") {
	const key = fold(plainTitle(expected));
	const main = fold(plainTitle(title));
	return !!main && (key === main || key === main + fold(plainTitle(subtitle)));
}

function archiveId(value?: string | null) {
	const match = value?.match(/^(?:https:\/\/(?:www\.ncbi\.nlm\.nih\.gov\/pmc|pmc\.ncbi\.nlm\.nih\.gov)\/articles\/)?(?:PMC)?(\d+)\/?$/i);
	return match && "PMC" + match[1] || undefined;
}

const mb = 1024 * 1024;

class HttpError extends Error {
	constructor(host: string, readonly status: number) {
		super(host + " returned HTTP " + status);
	}
}

async function download(url: string, type: string, cap: number, signal: AbortSignal, retry = true): Promise<Buffer> {
	signal.throwIfAborted();
	const key = process.env.OPENALEX_API_KEY?.trim();
	const request = key && url.startsWith("https://api.openalex.org/") ? url + "&api_key=" + encodeURIComponent(key) : url;
	const response = await safeFetch(request, {
		headers: { Accept: type, "User-Agent": "LearningHarness/1.0 (academic literature reader)" },
		signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
	});
	if (response.status === 429 && retry) {
		await response.body?.cancel().catch(() => {});
		const wait = Number(response.headers.get("retry-after") ?? "2");
		if (Number.isFinite(wait) && wait <= 10) {
			await delay(Math.max(1000, wait * 1000), undefined, { signal });
			return download(url, type, cap, signal, false);
		}
	}
	const reader = response.body?.getReader();
	try {
		if (!response.ok || !reader) throw new HttpError(new URL(url).hostname, response.status);
		const mime = response.headers.get("content-type")?.split(";")[0]?.toLowerCase().trim();
		const allowed = type === "binary/octet-stream"
			? [type, "application/octet-stream", ...(url.endsWith(".json") ? ["application/json"] : ["application/xml", "text/xml"])]
			: [type];
		if (!mime || !allowed.includes(mime)) throw new Error("Expected " + type);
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

export interface Candidate { doi: string; title: string; pmcid?: string }
const europe = "https://www.ebi.ac.uk/europepmc/webservices/rest/search?";
const pmc = "https://pmc-oa-opendata.s3.amazonaws.com/";
const doiPattern = /^10\.\d{4,9}\/[a-z0-9][a-z0-9._();/-]{0,230}$/;
const notice = /^(retract(ed|ion)|withdrawn|correction(?!\s+of\b)|corrigendum|erratum|expression of concern|study protocol|protocol for)\b/i;
const work = z.object({ doi: z.string().nullable(), title: z.string().nullable(), type: z.string(), is_retracted: z.boolean(), ids: z.object({ pmcid: z.string().nullish() }).nullish() });
const plos = z.object({ response: z.object({ docs: z.array(z.object({ id: z.string(), title: z.string() })) }) });
const crossref = z.object({ message: z.object({ items: z.array(z.object({ DOI: z.string(), title: z.array(z.string()).optional(),
	"updated-by": z.array(z.unknown()).optional(), "update-to": z.array(z.unknown()).optional() })) }) });
const med = z.object({ resultList: z.object({ result: z.array(z.object({
	doi: z.string().optional(), title: z.string().optional(), pmcid: z.string().optional(),
	source: z.string(), isOpenAccess: z.string().optional(), pubType: z.string().optional(),
})) }) });

export function canRead(p: Candidate) {
	return !!(journalFor(p.doi) || p.pmcid);
}

// Older briefs saved only titles and DOIs. Resolve these against the archive in small
// batches, then let obtainPaper independently verify every record and full text.
export async function resolveArchiveIds(candidates: Candidate[], signal: AbortSignal) {
	const ids = new Map<string, string>();
	const missing = candidates.filter(p => !canRead(p) && doiPattern.test(p.doi));
	for (let i = 0; i < missing.length; i += 12) {
		const batch = missing.slice(i, i + 12);
		const query = batch.map(p => 'DOI:"' + p.doi + '"').join(" OR ");
		const rows = med.parse(await metadata(europe + new URLSearchParams({ query, format: "json", pageSize: "100" }), signal));
		for (const row of rows.resultList.result) {
			const doi = canonicalDoi(row.doi ?? "");
			if (row.pmcid && /^PMC\d+$/.test(row.pmcid) && row.isOpenAccess === "Y" && batch.some(p => p.doi === doi))
				ids.set(doi, row.pmcid);
		}
	}
	return ids;
}

export async function discover(query: string, signal: AbortSignal) {
	const words = query.match(/[\p{L}\d]+/gu)?.slice(0, 8);
	if (!words?.length) throw new Error("Empty search terms");
	const terms = (keys: string[]) => keys.map(term => '"' + term + '"').join(" AND ");
	const fetchRows = (base: string, params: Record<string, string>) =>
		metadata(base + new URLSearchParams(params), AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
	const providers: Record<string, () => Promise<Candidate[]>> = {
		OpenAlex: async () => {
			const raw = await fetchRows("https://api.openalex.org/works?", {
				filter: "is_retracted:false", "search.title_and_abstract": query, select: "doi,title,type,is_retracted,ids", per_page: "50",
			});
			return z.object({ results: z.array(work) }).parse(raw).results.flatMap(row =>
				!row.is_retracted && row.doi && row.title && ["article", "review"].includes(row.type)
					? [{ doi: row.doi, title: row.title, ...(row.ids?.pmcid ? { pmcid: archiveId(row.ids.pmcid) } : {}) }] : []);
		},
		"Europe PMC": async () => {
			const search = async (keys: string[]) => {
				const raw = await fetchRows(europe, {
					query: keys.map(w => 'TITLE_ABS:"' + w + '"').join(" AND ") + " AND SRC:MED AND OPEN_ACCESS:Y",
					format: "json", pageSize: "50", synonym: "true",
				});
				return med.parse(raw).resultList.result.flatMap(row =>
					row.source === "MED" && row.doi && row.title && row.isOpenAccess === "Y" &&
					row.pmcid && /^PMC\d+$/.test(row.pmcid) && !/retract|erratum|preprint|comment|editorial/i.test(row.pubType ?? "")
						? [{ doi: row.doi, title: row.title, pmcid: row.pmcid }] : []);
			};
			const hits = await search(words);
			if (hits.length >= 5 || words.length < 3) return hits;
			try { return [...hits, ...await search(words.slice(0, 2))]; }
			catch (error) {
				if (!hits.length) throw error;
				return hits;
			}
		},
		PLOS: async () => {
			const search = async (terms: string) => plos.parse(await fetchRows("https://api.plos.org/search?", {
				q: "title:(" + terms + ") OR abstract:(" + terms + ")", fq: "doc_type:full", fl: "id,title", wt: "json", rows: "30",
			}));
			const exact = await search(terms(words));
			const data = exact.response.docs.length || words.length < 4 ? exact : await search(terms(words.slice(0, 3)));
			return data.response.docs.filter(row => /^10\.1371\/[^/]+$/i.test(row.id)).map(row => ({ doi: row.id, title: row.title }));
		},
		Crossref: async () => {
			const data = crossref.parse(await fetchRows("https://api.crossref.org/works?", {
				"query.title": query, filter: "type:journal-article", select: "DOI,title,update-to,updated-by", rows: "30",
			}));
			return data.message.items.flatMap(row => row.title?.[0] && !row["updated-by"]?.length && !row["update-to"]?.length ? [{ doi: row.DOI, title: row.title[0] }] : []);
		},
	};
	const settled = await Promise.allSettled(Object.values(providers).map(search => search()));
	signal.throwIfAborted();
	const pool = new Map<string, Candidate>();
	const unavailable: string[] = [];
	const counts = settled.map((result, i) => {
		const name = Object.keys(providers)[i]!;
		if (result.status === "rejected") {
			unavailable.push(name);
			return name + " unavailable";
		}
		for (const item of result.value) {
			const doi = canonicalDoi(item.doi);
			if (item.title.length > 700) continue;
			const title = clean(plainTitle(item.title));
			if (!doiPattern.test(doi) || doi.split("/").some(s => !s || /^\.+$/.test(s)) ||
				!title || notice.test(title)) continue;
			if (!pool.has(doi) || item.pmcid) pool.set(doi, { ...item, doi, title });
		}
		return name + " " + result.value.length;
	});
	if (unavailable.length === settled.length) throw new Error("All search services were unavailable");
	return { source: counts.join(", "), candidates: [...pool.values()], unavailable };
}

const registration = z.object({ message: z.object({
	DOI: z.string(), type: z.literal("journal-article"), ISSN: z.array(z.string()), title: z.array(z.string()), subtitle: z.array(z.string()).optional(),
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

const indexedJournal = z.object({
	doi: z.string(), is_retracted: z.literal(false), type: z.enum(["article", "review"]),
	primary_location: z.object({ source: z.object({
		is_in_doaj: z.literal(true), issn: z.array(z.string()), display_name: z.string().min(1),
		is_suspected_hijacked: z.boolean().optional(),
	}) }),
});

export class JournalUnavailable extends Error {}

async function journalMetadata(doi: string, signal: AbortSignal, retry = true): Promise<unknown> {
	const url = "https://api.openalex.org/works/https://doi.org/" + doi + "?select=doi,is_retracted,type,primary_location";
	try {
		return await metadata(url, signal);
	} catch (error) {
		signal.throwIfAborted();
		if (error instanceof SyntaxError) throw new Error("OpenAlex returned unreadable publication details");
		if (error instanceof HttpError && error.status === 404) throw new Error("OpenAlex has no record for this DOI");
		// download already handles rate limits. Probe once more on a timeout, network failure or 5xx.
		if (retry && (!(error instanceof HttpError) || error.status >= 500 || error.status === 408)) {
			await delay(750, undefined, { signal });
			return journalMetadata(doi, signal, false);
		}
		throw new JournalUnavailable("OpenAlex was unavailable for journal checks.");
	}
}

async function archivePaper(candidate: Candidate, issns: string[], year: number, signal: AbortSignal) {
	const { doi, pmcid, title } = candidate;
	if (!pmcid || !/^PMC\d+$/.test(pmcid)) throw new Error("No matching open archive copy");
	const index = indexedJournal.safeParse(await journalMetadata(doi, signal));
	if (!index.success || canonicalDoi(index.data.doi) !== doi) throw new Error("Could not confirm DOAJ journal and publication status");
	const source = index.data.primary_location.source;
	if (source.is_suspected_hijacked || !source.issn.some(id => issns.includes(id))) throw new Error("Journal identity mismatch");
	const listing = await download(pmc + "?list-type=2&delimiter=%2F&prefix=" + pmcid + ".", "application/xml", mb, signal);
	const entries = new DOMParser().parseFromString(listing.toString("utf8"), "text/xml");
	const versions = [...entries.querySelectorAll("CommonPrefixes > Prefix")].map(node => node.textContent ?? "")
		.filter(prefix => /^PMC\d+\.\d+\/$/.test(prefix) && prefix.startsWith(pmcid + "."))
		.map(prefix => Number(prefix.split(".")[1]!.slice(0, -1)));
	if (!versions.length || entries.querySelector("IsTruncated")?.textContent !== "false") throw new Error("No current archive version");
	const id = pmcid + "." + Math.max(...versions);
	const base = pmc + id + "/" + id;
	const record = z.object({
		pmcid: z.string(), version: z.number(), doi: z.string(), title: z.string(),
		is_pmc_openaccess: z.boolean(), is_retracted: z.boolean(), is_manuscript: z.boolean(), is_historical_ocr: z.boolean(),
	}).safeParse(JSON.parse((await download(base + ".json", "binary/octet-stream", mb, signal)).toString("utf8")));
	if (!record.success) throw new Error("Archive identity, access or publication status unconfirmed");
	const report = record.data;
	if (report.pmcid !== pmcid || report.version !== Math.max(...versions) || report.is_retracted !== false ||
		report.is_pmc_openaccess !== true || report.is_manuscript !== false || report.is_historical_ocr !== false ||
		canonicalDoi(report.doi) !== doi) {
		throw new Error("Archive identity, access or publication status unconfirmed");
	}
	const bytes = await download(base + ".xml", "binary/octet-stream", 8 * mb, signal);
	const doc = new DOMParser().parseFromString(bytes.toString("utf8"), "text/xml");
	const root = doc.documentElement;
	if (!root) throw new Error("Archive article identity, type or acceptance unconfirmed");
	const meta = root.querySelector("front > article-meta");
	const articleType = root.getAttribute("article-type") ?? "";
	const field = (selector: string) => clean(meta?.querySelector(selector)?.textContent ?? "");
	if (root.localName !== "article" || !["research-article", "review-article", "systematic-review"].includes(articleType) ||
		canonicalDoi(field('article-id[pub-id-type="doi"]')) !== doi || field('article-id[pub-id-type="pmcid-ver"]') !== id ||
		!sameTitle(title, report.title, field("title-group > subtitle")) ||
		!sameTitle(title, field("title-group > article-title"), field("title-group > subtitle")) || !field('history date[date-type="accepted"]') ||
		[...(meta?.querySelectorAll("related-article") ?? [])].some(link =>
			/retract|correct|concern|errat/i.test(link.getAttribute("related-article-type") ?? "")) ||
		!Array.from(root.querySelectorAll("front > journal-meta > issn")).some(el => issns.includes(clean(el.textContent ?? "")))) {
		throw new Error("Archive article identity, type or acceptance unconfirmed");
	}
	const sections: Passage[] = [];
	for (const section of root.querySelectorAll("article > body > sec")) {
		if (section.parentElement?.parentElement !== root) continue;
		const label = clean(section.querySelector("title")?.textContent ?? "");
		if (/^(abstract|references|acknowledg)/i.test(label)) continue;
		const paragraphs = [...section.querySelectorAll("sec > title, p")]
			.filter(el => el.localName === "p" || el.parentElement !== section)
			.map(el => clean(el.textContent ?? "")).filter(Boolean);
		if (paragraphs.length) sections.push({ page: sections.length + 1, label: label || undefined, text: paragraphs.join("\n\n") });
	}
	if (sections.length < 2 || sections.reduce((n, p) => n + p.text.length, 0) < 1500) throw new Error("No readable full text");
	const url = "https://pmc.ncbi.nlm.nih.gov/articles/" + pmcid + "/";
	const reviewEvidence = source.display_name + " · " + articleType +
		" · DOAJ journal via OpenAlex, accepted article in PMC Open Access, DOI and ISSN matched with Crossref · " + id;
	return { info: { title, doi, year, journal: source.display_name, reviewEvidence, accessed: new Date().toISOString(),
		url, format: "xml" as const }, bytes, passages: sections };
}

export async function obtainPaper(candidate: Candidate, signal: AbortSignal) {
	const { doi } = candidate;
	const entry = journalFor(doi);
	if (!doiPattern.test(doi) || doi.split("/").some(part => !part || /^\.+$/.test(part)) || notice.test(candidate.title) || (!entry && !candidate.pmcid)) throw new Error("No verified review policy for this journal");
	const data = await metadata("https://api.crossref.org/works/" + doi, signal);
	const record = registration.safeParse(data);
	if (!record.success) throw new Error("Unresolved Crossref publication status");
	const m = record.data.message;
	const year = m.published["date-parts"][0]?.[0];
	if (!year || canonicalDoi(m.DOI) !== doi || (entry && !m.ISSN.includes(entry.issn)) || !sameTitle(candidate.title, m.title[0] ?? "", m.subtitle?.[0])) throw new Error("Crossref identity mismatch");
	if (m["updated-by"]?.length || m["update-to"]?.length) throw new Error("Crossref publication notice: " + (m["updated-by"]?.[0]?.type ?? "update"));
	const references = (m.reference ?? []).flatMap(ref => {
		const doi = canonicalDoi(ref.DOI ?? "");
		return journalFor(doi) && ref["article-title"] ? [{ doi, title: ref["article-title"] }] : [];
	});
	if (!entry) return { ...await archivePaper(candidate, m.ISSN, year, signal), references };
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
	if (!journal || !title || canonicalDoi(meta("doi")) !== doi ||
		!sameTitle(title, m.title[0] ?? "", m.subtitle?.[0])) throw new Error("Publisher identity mismatch");
	if (document.querySelector('.amendment,[class*="Retraction"],[class*="Corrigendum"]') ||
		notice.test(title)) throw new Error("Publisher notice or protocol");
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
		if (!cover.toLowerCase().replace(/\s/g, "").includes(doi) || !fold(cover).includes(fold(plainTitle(title)))) throw new Error("PDF title or DOI mismatch");
		if (passages.reduce((n, p) => n + p.text.length, 0) < 1500) throw new Error("No readable full text");
		return { info: { ...info, url: pdf, format: "pdf" as const }, bytes, passages, references };
	}
	return { info: { ...info, url, format: "html" as const }, bytes: html, passages: htmlSections(document, frontiers), references };
}
