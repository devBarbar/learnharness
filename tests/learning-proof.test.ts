import assert from "node:assert/strict";
import { test } from "node:test";
import { cardRecall, learningProof, pairedGain, secondRubric, studyTime, type ProofInput, type SecondGrades, type StudyStretch } from "../src/core/learning-proof.ts";
import type { Check } from "../src/core/retention.ts";

const hour = 3_600_000, day = 24 * hour;
const start = new Date(2026, 5, 1, 9).getTime(), now = start + 20 * day;
const session = (id = "s") => ({ id, title: "Session " + id }) as ProofInput["sessions"][number];

/** One topic: a first try, practice, an application the same day and a check `gap` days later. */
function topic(id: string, first: number, later?: number, { gap = 2, chatId = "s", practised = false, alone = false } = {}): Check[] {
	const at = (h: number) => ({ at: start + h * hour, posed: start + h * hour - 60_000 });
	const check = (n: number, h: number, rest: Partial<Check>): Check => ({ chatId, nodeId: id, title: "Topic " + id, answerId: `${chatId}-${id}-${n}`, ...at(h), ...rest });
	return [
		...(practised ? [check(0, 0, { grade: "partial" })] : []),
		check(1, 1, { checkpoint: "start", grade: first ? "partial" : "missed", scorePercent: first }),
		check(2, 2, { grade: "partial" }),
		...(later === undefined ? [] : [
			check(3, 3, { checkpoint: "apply", grade: "partial", scorePercent: 50 }),
			check(4, 3 + gap * 24, { checkpoint: "followup", grade: alone ? "independent" : "partial", scorePercent: later }),
		]),
	];
}
/** `n` topics whose later score is `gains` points above the first try. */
const topics = (gains: number[], first = 30) => gains.flatMap((g, i) => topic("t" + i, first, first + g));
const blind = (checks: Check[], shift = (c: Check) => c.scorePercent!): SecondGrades => Object.fromEntries(checks.flatMap(c =>
	c.scorePercent === undefined ? [] : [[c.answerId, { at: now, rubric: secondRubric, model: "test:grader", tries: 1, chat: c.chatId, score: shift(c) }]]));
const proof = (checks: Check[], rest: Partial<ProofInput> = {}) => learningProof({ checks, sessions: [session()], second: {}, results: [], now, ...rest });

test("the 95% range matches a worked example", () => {
	// Mean 10, sample SD 5, t(4) = 2.776.
	const { mean, low, high } = pairedGain([4, 7, 10, 11, 18])!;
	assert.equal(mean, 10);
	assert.ok(Math.abs((high! - low!) / 2 - 2.776 * Math.sqrt(27.5 / 5)) < 1e-9);
	assert.deepEqual(pairedGain([12]), { mean: 12 });
	assert.equal(pairedGain([]), undefined);
	const wide = pairedGain(Array.from({ length: 61 }, (_, i) => i % 2 ? 1 : -1))!;
	assert.ok(Math.abs(wide.high! - wide.mean - 2 * Math.sqrt(1.0164 / 61)) < 0.01);
});

test("a pair needs a first try before practice and a check at least a day after the last work", () => {
	const none = proof([...topic("a", 20), ...topic("b", 20, 80, { practised: true }), ...topic("c", 20, 80, { gap: 0.9 })]);
	assert.equal(none.pairs, 0);
	assert.equal(none.verdict, "none");
	assert.equal(none.waiting, 2);
	// The practised topic still shows whether something was kept.
	assert.deepEqual(none.later, { count: 1, alone: 0, week: 0, weekAlone: 0 });
	assert.deepEqual(none.topics.map(t => [t.title, t.first.score, t.later]), [["Topic a", 20, undefined], ["Topic c", 20, undefined]]);

	const one = proof(topic("a", 35, 62));
	assert.equal(one.verdict, "early");
	assert.equal(one.note, "1 topic counts so far: you scored 27 points higher a day or more later than on your first try. A solid answer needs 10.");
	assert.deepEqual(one.topics[0]!.later, { at: start + 51 * hour, score: 62, alone: false, days: 1 });
});

test("the latest later check counts, also when it is worse", () => {
	const checks = topic("a", 35, 62);
	const last = { ...checks.at(-1)!, answerId: "last", at: start + 6 * day, posed: start + 6 * day - 60_000, scorePercent: 30 };
	const result = proof([...checks, last]);
	assert.equal(result.gain!.mean, -5);
	assert.equal(result.later.count, 2);
	// A check with help or a repeated question can't replace it.
	assert.equal(proof([...checks, { ...last, helped: true }]).gain!.mean, 27);
	assert.equal(proof([...checks, { ...last, repeated: true }]).gain!.mean, 27);
});

test("yes needs ten topics, more than chance and the second grading", () => {
	const gains = [20, 10, 30, 15, 25, 20, 10, 30, 15, 25], checks = topics(gains);
	const up = proof(checks);
	assert.equal(up.verdict, "up");
	assert.match(up.note, /On 10 topics on average you scored 20 points higher .* The second grading isn’t finished yet\.$/);
	assert.equal(proof(checks, { second: blind(checks) }).verdict, "yes");
	assert.equal(proof(topics(gains.slice(1)), { second: blind(checks) }).verdict, "up");
	assert.match(proof(topics(gains.slice(1))).note, /A solid answer needs 1 more topic\.$/);
	assert.equal(proof(topics(gains.slice(6)), { second: blind(checks) }).verdict, "early");
	// The second grader sees no difference between early and late answers.
	const flat = proof(checks, { second: blind(checks, () => 50) });
	assert.equal(flat.verdict, "unclear");
	assert.match(flat.note, /doesn’t show that gain\.$/);
	// Two answers without a second grade are too few to hold it back, three are not.
	const without = (n: number) => { const grades = blind(checks); for (let i = 0; i < n; i++) delete grades[`s-t${i}-4`]; return proof(checks, { second: grades }).verdict; };
	assert.equal(without(2), "yes");
	assert.equal(without(3), "up");
});

test("a second grading that disagrees holds a good result back once it covers half of the topics", () => {
	const checks = topics(Array(10).fill(70), 10);
	const graded = (n: number, gain: number) => proof(checks, { second: Object.fromEntries(Object.entries(blind(checks, c => c.checkpoint === "start" ? 50 : 50 + gain)).filter(([id]) => Number(id.split("-t")[1]!.split("-")[0]) < n)) });
	for (const gain of [-40, 0]) {
		assert.equal(graded(4, gain).verdict, "up");
		for (const n of [5, 7, 8, 10]) assert.equal(graded(n, gain).verdict, "unclear");
	}
	assert.match(graded(7, -40).note, /doesn’t show that gain\. It covers 7 of these topics so far\.$/);
	assert.match(graded(10, -40).note, /doesn’t show that gain\.$/);
	assert.equal(graded(7, 30).verdict, "up");
	assert.equal(graded(8, 30).verdict, "yes");
	// A tiny gain, however even, confirms nothing.
	assert.equal(graded(10, 1).verdict, "up");
	assert.match(graded(10, 1).note, /doesn’t clearly confirm it yet\.$/);
	// Grades by an older rule count for nothing.
	const second = blind(checks);
	for (const id in second) if (id.endsWith("-1")) second[id] = { ...second[id]!, rubric: secondRubric - 1 };
	const mixed = proof(checks, { second });
	assert.deepEqual([mixed.verdict, mixed.blind.pairs, mixed.blind.answers], ["up", 0, 20]);
});

test("the first new case counts when it comes a day or more after the last work", () => {
	const [first, coached] = topic("a", 30);
	const apply = (hours: number, rest: Partial<Check> = {}): Check => ({ ...first!, answerId: "apply", checkpoint: "apply", at: coached!.at + hours * hour, posed: coached!.at + hours * hour, grade: "independent", scorePercent: 90, ...rest });
	const counted = (...checks: Check[]) => { const { pairs, waiting, gain, later } = proof(checks); return [pairs, waiting, gain?.mean, later.alone]; };
	assert.deepEqual(counted(first!, coached!, apply(23)), [0, 1, undefined, 0]);
	assert.deepEqual(counted(first!, coached!, apply(24)), [1, 0, 60, 1]);
	// Without coaching the first try is the last work.
	assert.deepEqual(counted(first!, apply(72)), [1, 0, 60, 1]);
	// Practice in between starts the day again.
	assert.deepEqual(counted(first!, coached!, { ...coached!, answerId: "more", at: coached!.at + 30 * hour, posed: coached!.at + 30 * hour }, apply(48)), [0, 1, undefined, 0]);
	assert.deepEqual(counted(first!, coached!, apply(48, { helped: true })), [0, 1, undefined, 0]);
	assert.deepEqual(counted(first!, coached!, apply(48), apply(120, { answerId: "later", checkpoint: "followup", grade: "partial", scorePercent: 50 })), [1, 0, 20, 1]);
});

test("scattered, small and negative results get no yes", () => {
	const all = (gains: number[]) => { const checks = topics(gains, 50); return proof(checks, { second: blind(checks) }); };
	const scattered = all([50, -40, 45, -45, 50, -30, 40, -35, 50, -20]);
	assert.equal(scattered.verdict, "up");
	assert.match(scattered.note, /differ too much between topics to be sure\.$/);
	assert.equal(all([4, 2, 3, 1, 4]).verdict, "unclear");
	// Sure, but too small: more topics alone never turn it into a yes.
	const small = all([4, 3, 4, 3, 4, 3, 4, 3, 4, 3]);
	assert.equal(small.verdict, "unclear");
	assert.match(small.note, /you scored 3\.5 points higher .* too little to call it a gain\.$/);
	assert.match(all([5, 4, 5, 4, 5, 4, 5, 5, 5, 4]).note, /you scored 4\.6 points higher/);
	assert.equal(all([-4, -2, -3, -1, -4]).verdict, "unclear");
	const worse = all(Array(10).fill(-3));
	assert.equal(worse.verdict, "no");
	assert.equal(worse.note, "On 10 topics on average you scored 3 points lower a day or more later than on your first try.");
	assert.match(all(Array(10).fill(0)).note, /you scored the same a day or more later as on your first try/);
});

test("deleted and paused sessions, courses and practice stay out", () => {
	const checks = [...topic("a", 20), ...topic("a", 20, 70, { chatId: "other" })];
	assert.equal(proof(checks).pairs, 0);
	const both = proof(checks, { sessions: [{ ...session(), paused: true }, session("other")] });
	assert.equal(both.pairs, 1);
	assert.equal(both.waiting, 0);
});

test("facts name what is measured and nothing that isn't", () => {
	const checks = [...topic("a", 35, 62), ...topic("b", 10, 90, { gap: 9, alone: true })];
	const second = blind(checks, c => c.scorePercent! - 6);
	second["s-a-1"] = { ...second["s-a-1"]!, model: "none" };
	const { facts, blind: again } = proof(checks, { second, cards: { count: 20, held: 13 }, study: [] });
	assert.deepEqual(facts, [
		{ label: "Solved alone a day or more later", value: "1 of 2", note: "After a week or more: 1 of 1" },
		{ label: "Cards remembered a day or more later", value: "13 of 20" },
		{ label: "Active study time, last 7 days", value: "0 min" },
		{ label: "Second grading", value: "6 points apart", note: "5 answers graded again by AI that doesn’t know when you wrote them" },
	]);
	assert.equal(again.pairs, 2);
	assert.deepEqual(proof([]).facts, [
		{ label: "Solved alone a day or more later", value: "None yet" },
		{ label: "Active study time, last 7 days", value: "Not recorded yet" },
	]);
});

test("the pace compares topics started with topics left", () => {
	const recent = (id: string, daysAgo: number): Check[] => [{ ...topic(id, 20)[0]!, at: now - daysAgo * day, posed: now - daysAgo * day }];
	const at = (days: number, left: number, checks: Check[]) => proof(checks, { sessions: [{ ...session(), pace: { left, topics: 40, days } }] }).facts.at(-1)!;
	const four = [1, 2, 3, 6].flatMap(n => recent("t" + n, n));
	assert.deepEqual(at(30, 28, four), { label: "Session s", value: "Behind", note: "28 of 40 topics without an answer yet, 30 days left. That takes 7 new topics a week. You’re at about 4." });
	assert.equal(at(60, 28, four).value, "On pace");
	assert.equal(at(3, 28, four).note, "28 of 40 topics without an answer yet, 3 days left.");
	// Two weeks count, whatever happened before them.
	assert.match(at(30, 28, [...four, ...recent("old", 40)]).note!, /You’re at about 2\.$/);
	assert.match(at(30, 39, recent("old", 40)).note!, /You’re at about 0\.$/);
	// The topic a young plan began with counts as well.
	for (const age of [7, 9, 14]) assert.equal(at(20, 1, recent("only", age)).value, "On pace");
	// A topic the plan no longer has isn't missing anything.
	const dropped = topic("a", 20).map(c => ({ ...c, dropped: true as const }));
	assert.equal(proof([...dropped, ...topic("b", 20)]).waiting, 1);
	assert.equal(proof(topic("a", 20, 60).map(c => ({ ...c, dropped: true as const }))).pairs, 1);
});

test("study time counts once when two devices are open", () => {
	const s = (end: number, seconds: number, device: StudyStretch["device"] = "ipad"): StudyStretch => ({ at: now - end * 1000, seconds, device, where: "session" });
	assert.equal(studyTime([s(0, 60), s(30, 60, "desktop"), s(200, 60)], 0, now), 150_000);
	assert.equal(studyTime([s(0, 60)], now - 20_000, now), 20_000);
	assert.equal(studyTime([s(100, 60)], now - 20_000, now), 0);
});

test("results are listed newest first", () => {
	const result = (id: string, date: string, at = 1) => ({ id, at, date, name: id, percent: 80 });
	assert.deepEqual(proof([], { results: [result("a", "2026-01-02"), result("b", "2026-03-01"), result("c", "2026-03-01", 2)] }).results.map(r => r.id), ["c", "b", "a"]);
});

test("only reviews a day or more apart show whether a card was remembered", () => {
	const review = (hours: number, rating: number) => ({ at: now, rating, before: { last_review: now - hours * hour } });
	assert.deepEqual(cardRecall([{ at: now, rating: 4, before: {} }, review(1, 4), review(24, 1), review(30, 2), review(200, 4)]), { count: 3, held: 2 });
});
