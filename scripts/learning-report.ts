/**
 * Is the learner learning? The same answer as "Is it working?" in Progress,
 * week by week, and how complete the data behind it is. Start here when the
 * learner asks for their progress. docs/learning-measurement.md explains the
 * figures.
 *
 *   npx tsx scripts/learning-report.ts --data <dir> [--weeks 12] [--titles] [--json]
 *
 * Reads <dir> and writes nothing. Session names, topics and the names of real
 * results only appear with --titles, questions and answers never.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { cardRecall, durationText, learningProof, secondScore, studyTime } from "../src/core/learning-proof.ts";
import { lessonChecks, type Check } from "../src/core/retention.ts";
import { projectSessionEvidence } from "../src/core/session-evidence.ts";
import { comparable, sessionProgress } from "../src/core/session-progress.ts";
import { studyDate } from "../src/core/session-target.ts";

function fail(message: string): never {
	console.error(message + "\nUsage: npx tsx scripts/learning-report.ts --data <dir> [--weeks 12] [--titles] [--json]");
	process.exit(1);
}
const options = (() => {
	try { return parseArgs({ options: { data: { type: "string" }, weeks: { type: "string", default: "12" }, titles: { type: "boolean" }, json: { type: "boolean" } } }).values; }
	catch { return fail("Unknown option."); }
})();
const weeks = Number(options.weeks);
if (!options.data || !Number.isInteger(weeks) || weeks < 1) fail("Name the data folder.");
const data = path.resolve(options.data);
let files: string[] = [];
try { files = fs.readdirSync(path.join(data, "chats")).filter(name => name.endsWith(".json")); }
catch { fail("There is no chats folder in there."); }
process.env.LH_DATA_DIR = data;
const { learningStore } = await import("../src/store/learning.ts");

const now = Date.now(), checks: Check[] = [], answered: number[] = [];
const sessions: ReturnType<typeof sessionProgress>[] = [];
let unreadable = 0, written = 0, graded = 0;
for (const file of files) {
	try {
		const chat = JSON.parse(fs.readFileSync(path.join(data, "chats", file), "utf8")) as ChatRecord;
		if (!chat.messages.length) continue;
		const events = projectSessionEvidence(chat)?.events;
		if (!events) { unreadable++; continue; }
		for (const e of events) if ((e.kind === "answer" || e.kind === "work") && e.atMs && !e.dismissed) answered.push(e.atMs);
		if (chat.kind === "practice" || chat.course) continue;
		const own = lessonChecks(chat, events, true);
		checks.push(...own);
		sessions.push(sessionProgress(chat, own, now));
		written += own.filter(c => !c.skipped).length;
		graded += own.filter(c => !c.skipped && c.grade).length;
	} catch { unreadable++; }
}
if (!options.titles) sessions.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).forEach((s, i) => { s.title = "Session " + (i + 1); });

let reviews: Parameters<typeof cardRecall>[0] = [];
try { reviews = JSON.parse(fs.readFileSync(path.join(data, "core-plugin-data", "flashcards", "flashcards.json"), "utf8")).reviews ?? []; } catch { /* The plugin is optional. */ }
const study = learningStore.readStudy(), studyFrom = (study ?? []).reduce((least, s) => Math.min(least, s.at), Infinity), second = learningStore.readSecond(), results = learningStore.readResults();
const upTo = (end: number) => learningProof({ checks: checks.filter(c => c.at < end), sessions, second, results, study, now: end,
	cards: cardRecall(reviews.filter(r => r.at < end)) });
const proof = upTo(now);

const monday = new Date(now);
monday.setHours(0, 0, 0, 0);
monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
const first = [...answered, ...checks.map(c => c.at), ...reviews.map(r => r.at), studyFrom].reduce((a, b) => Math.min(a, b), now);
const rows = Array.from({ length: weeks }, (_, i) => {
	// Calendar weeks, also across a clock change.
	const from = new Date(monday), to = new Date(monday);
	from.setDate(from.getDate() - 7 * (weeks - 1 - i));
	to.setDate(to.getDate() - 7 * (weeks - 2 - i));
	return { from: from.getTime(), to: Math.min(now, to.getTime()) };
}).filter(({ to }) => to > first).map(({ from, to }) => {
	const before = upTo(from), after = upTo(to), inside = (at: number) => at >= from && at < to;
	return { week: studyDate(from), answers: answered.filter(inside).length, minutes: study && to > studyFrom ? Math.round(studyTime(study, from, to) / 60_000) : undefined,
		firstTries: after.topics.filter(t => inside(t.first.at)).length, laterChecks: after.later.count - before.later.count, solvedAlone: after.later.alone - before.later.alone,
		cards: cardRecall(reviews.filter(r => inside(r.at))), pairs: after.pairs, gain: after.gain && Math.round(after.gain.mean), verdict: after.verdict };
});

const scored = checks.filter(c => (c.checkpoint || c.task) && comparable(c)), rated = checks.filter(c => !c.skipped && c.confidence !== undefined);
const coverage = {
	sessions: sessions.length, unreadable, writtenChecks: written, graded,
	scoredChecks: scored.length, gradedTwice: scored.filter(c => secondScore(second, c.answerId) !== undefined).length,
	secondGraders: [...new Set(scored.filter(c => secondScore(second, c.answerId) !== undefined).map(c => second[c.answerId]!.model))].filter(model => model !== "none"),
	// Until 28 December 2026 the scale started at 50, so an untouched 50 says nothing.
	confidence: rated.filter(c => c.confidence !== 50 || c.at >= Date.parse("2026-12-28")).length,
	studyDays: study ? new Set(study.map(s => studyDate(s.at))).size : 0, studySince: study?.length ? studyDate(studyFrom) : undefined,
	realResults: results.length,
};

if (options.json) {
	const { topics, results: real, ...rest } = proof;
	console.log(JSON.stringify({ at: new Date(now).toISOString(), proof: { ...rest, ...(options.titles && { topics, results: real }) }, weeks: rows, coverage }, null, "\t"));
} else {
	const round = (n?: number) => n === undefined ? "?" : String(Math.round(n));
	const range = (g?: { mean: number; low?: number; high?: number }) => g ? `${round(g.mean)} points${g.low === undefined ? "" : `, 95% range ${round(g.low)} to ${round(g.high)}`}` : "none yet";
	console.log(`${proof.title}\n${proof.note}\n`);
	console.log(`Average gain, tutor’s scores:   ${range(proof.gain)} (${proof.pairs} topics)`);
	console.log(`Average gain, second grading:   ${range(proof.blind.gain)} (${proof.blind.pairs} topics)`);
	for (const { label, value, note } of proof.facts) console.log(`${label}: ${value}${note ? ". " + note : ""}`);
	if (options.titles) {
		console.log("\nTopics, first try → latest later check");
		for (const t of proof.topics) console.log(`  ${t.first.score}% → ${t.later ? `${t.later.score}% after ${t.later.days} d${t.later.alone ? ", alone" : ""}` : "missing"}  ${t.title} (${t.session})`);
	}
	if (results.length) console.log("\nReal results");
	for (const r of proof.results) console.log(`  ${r.date}  ${[r.percent !== undefined && r.percent + "%", r.passed !== undefined && (r.passed ? "passed" : "not passed")].filter(Boolean).join(", ")}${options.titles ? "  " + r.name : ""}`);
	console.log("\nWeek from    Answers  Study time  First tries  Later checks  Alone  Cards kept  Topics counted  Gain  Verdict");
	for (const r of rows) console.log([r.week.padEnd(11), String(r.answers).padStart(8), (r.minutes === undefined ? "–" : durationText(r.minutes * 60_000)).padStart(11), String(r.firstTries).padStart(12),
		String(r.laterChecks).padStart(13), String(r.solvedAlone).padStart(6), (r.cards.count ? `${r.cards.held}/${r.cards.count}` : "–").padStart(11), String(r.pairs).padStart(15), (r.gain === undefined ? "–" : String(r.gain)).padStart(5), "  " + r.verdict].join(" "));
	console.log(`\nData: ${coverage.sessions} lessons${unreadable ? `, ${unreadable} unreadable` : ""}. ${graded} of ${written} written checks have a grade. ${coverage.gradedTwice} of ${coverage.scoredChecks} scored checks were graded twice${coverage.secondGraders.length ? ` (${coverage.secondGraders.join(", ")})` : ""}. ${coverage.confidence} answers have a usable confidence. Study time ${coverage.studySince ? `on ${coverage.studyDays} days since ${coverage.studySince}` : "not recorded yet"}. ${coverage.realResults} real results.`);
}
