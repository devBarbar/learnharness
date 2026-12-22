import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { studyObservations } from "../src/core/study.ts";
import { assistedPractice, dismissedPractice, cuedCheck } from "./helpers/session-query-fixtures.ts";
import { goalView, goalPrompt, type Goal } from "../src/core/performance.ts";
import type { LiveTurnState, LhViewPart } from "../src/core/view.ts";
import { GoalVisibility } from "../src/server/pi/goal-visibility.ts";
import { normalizedTask } from "../src/core/practice-evidence.ts";
import { practiceStarter } from "../src/core/spaced-reasoning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-performance-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { GET, POST } = await import("../app/api/performance-goals/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const token = "n".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const post = (request: unknown, auth = true) => mobilePost(new Request(url, { method: "POST", headers: auth ? headers : {}, body: JSON.stringify({ action: "goals", request }) }));
const get = () => mobileGet(new Request(url + "?view=goals", { headers }));
const definition = { task: "Review a paper", criteria: "Justify a verdict", conditions: "No cues", days: 7 };
const t = new Date(2026, 6, 1, 12).getTime();
const link = { chatId: assistedPractice.id, at: t, kind: "attempt" as const, strategy: "Sketch", focus: "" };
const goal: Goal = { id: crypto.randomUUID(), ...definition, sessions: [link], attempts: [] };

test("desktop and mobile share goals, reject stale writes and preserve ordinary chats on deletion", async () => {
	assert.equal((await mobileGet(new Request(url + "?view=goals"))).status, 403);
	const { revision } = await (await get()).json();
	const create = { op: "create", revision, ...definition };
	assert.equal((await post(create, false)).status, 403);
	assert.equal((await post({ ...create, days: 0 })).status, 400);
	assert.equal((await post({ ...create, criteria: "  " })).status, 400);
	const response = await POST(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(create) }));
	const created = await response.json();
	assert.equal(response.status, 200);
	assert.equal((await post(create)).status, 409);
	const id = created.selected;
	const start = { id, revision: created.revision, op: "start", kind: "attempt", strategy: "Sketch", focus: "" };
	const opened = await (await post(start)).json();
	const chat = stores.chatStore.getChat(opened.chatId)!;
	assert.equal(chat.kind, "practice");
	assert.match(practiceStarter(chat.messages)!, /whole task/);
	assert.match(JSON.stringify(chat.messages), /Justify a verdict/);
	assert.equal((await post(start)).status, 409);
	assert.equal((await (await post({ ...start, revision: opened.revision })).json()).chatId, chat.id);
	const lesson = await (await mobileGet(new Request(url + "?id=" + chat.id, { headers }))).json();
	assert.match(lesson.starter, /whole task/);
	assert.deepEqual(lesson.items, []);
	stores.chatStore.saveMessages(chat.id, [...chat.messages, ...assistedPractice.messages]);
	const current = await (await get()).json();
	assert.equal(current.goals[0].attempts[0].result, "assisted");
	assert.doesNotMatch(JSON.stringify(current), /outer rate at 5/);
	assert.equal((await post({ op: "skip", id, revision: current.revision, chatId: chat.id })).status, 409);
	const drill = await (await post({ ...start, kind: "drill", revision: current.revision })).json();
	assert.match(JSON.stringify(stores.chatStore.getChat(drill.chatId)?.messages), /after a cue/);
	const coach = await (await post({ ...start, kind: "coach", revision: drill.revision })).json();
	assert.equal(stores.chatStore.getChat(coach.chatId)?.kind, undefined);
	const log = { id, revision: coach.revision, op: "log", result: "missed", evidence: "Reviewer found an error", strategy: "Sketch" };
	assert.equal((await post({ ...log, result: "mastered" })).status, 400);
	const logged = await (await post(log)).json();
	assert.equal(logged.goals[0].attempts[0].evidence, log.evidence);
	assert.equal(logged.goals[0].comparison.length, 2);
	stores.chatStore.deleteChat(chat.id);
	const refreshed = await (await GET()).json();
	assert.equal(refreshed.goals[0].attempts.length, 1);
	const retry = await (await post({ ...start, revision: logged.revision })).json();
	assert.notEqual(retry.chatId, chat.id);
	const { createPracticeGate, admitPracticeProblem } = await import("../src/agent/tools/practice.ts");
	const { exposedGoalTasks } = await import("../src/server/performance.ts");
	const gate = createPracticeGate({ chatId: retry.chatId, chatStore: stores.chatStore, exposedGoalTasks });
	// The draft and even the gate precede a newly exposed problem on another device.
	const drillChat = stores.chatStore.getChat(drill.chatId)!;
	stores.chatStore.saveMessages(drill.chatId, [...drillChat.messages, ...dismissedPractice.messages]);
	assert.ok(admitPracticeProblem(gate, { statement: "Find the derivative of a triple composition." })?.isError);
	assert.ok(admitPracticeProblem(gate, { statement: "   \n\t" })?.isError);
	assert.equal(gate.problemActive, false);
	assert.ok(admitPracticeProblem(gate, { statement: "Desktop only" }, undefined, "coding_problem")?.isError);
	const lessonChat = stores.chatStore.getChat(coach.chatId)!;
	const example = assistedPractice.messages[3]!;
	assert.ok(example.role === "assistant");
	stores.chatStore.saveMessages(coach.chatId, [...lessonChat.messages,
		{ ...example, content: [{ type: "text", text: "Worked example: Compare two cohorts. Here is my solution." }] }]);
	assert.ok(admitPracticeProblem(gate, { statement: "Compare two cohorts." })?.isError);
	const side = structuredClone(cuedCheck.sideChats!);
	side[0]!.messages[1]!.text = "Worked example: Compare two trials. My approach follows.";
	stores.chatStore.updateSideChats(coach.chatId, () => side);
	assert.ok(admitPracticeProblem(gate, { statement: "**Task:** Compare two trials." })?.isError);
	assert.ok(admitPracticeProblem(gate, { statement: "Compare *two* trials." })?.isError);
	assert.ok(admitPracticeProblem(gate, { statement: "**Problem 1:** Find the derivative of a triple composition." })?.isError);
	assert.doesNotMatch(JSON.stringify(await (await get()).json()), /Here is my solution/);
	const longIntro = "Case background. ".repeat(40);
	const extended = structuredClone(dismissedPractice.messages);
	const question = extended[0]!;
	assert.ok(question.role === "assistant" && question.content[0]?.type === "toolCall");
	question.content[0].arguments.statement = longIntro + "Compare A to B.";
	stores.chatStore.saveMessages(drill.chatId, [...drillChat.messages, ...extended]);
	assert.ok(admitPracticeProblem(gate, { statement: longIntro + "Compare A to B." })?.isError);
	assert.equal(admitPracticeProblem(gate, { statement: longIntro + "Compare C to D." }), undefined);
	const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
	const skipRequest = { op: "skip", revision: retry.revision, id, chatId: retry.chatId };
	assert.ok(beginTurn(retry.chatId));
	try { assert.equal((await post(skipRequest)).status, 409); }
	finally { endTurn(retry.chatId); }
	const skip = await (await post(skipRequest)).json();
	assert.equal(skip.goals[0].pending, undefined);
	assert.equal(skip.goals[0].attempts.length, 1);
	const unlinked = stores.chatStore.getChat(retry.chatId)!;
	stores.chatStore.saveMessages(unlinked.id, [...unlinked.messages, ...assistedPractice.messages]);
	const { studyEvidence } = await import("../src/server/study.ts");
	assert.ok(!studyEvidence().events.some(e => e.chatId === unlinked.id));
	assert.equal((await post({ op: "remove", revision: skip.revision, id })).status, 200);
	assert.ok(stores.chatStore.getChat(coach.chatId));
	assert.ok(!studyEvidence().events.some(e => e.chatId === unlinked.id), "deleting a goal must not restore skipped credit");
	assert.deepEqual((await (await GET()).json()).goals, []);
});

test("only an acknowledged first task with work and no help earns independent credit", () => {
	const chat = structuredClone(assistedPractice);
	const message = chat.messages[5]!;
	assert.ok(message.role === "assistant" && message.content[0]?.type === "toolCall");
	message.content[0].arguments = { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Good" };
	const read = () => goalView(goal, () => chat, t).attempts[0]?.result;
	assert.equal(read(), "assisted");
	chat.messages.splice(2, 2);
	assert.equal(read(), "independent");
	const opening = chat.messages[0]!;
	assert.ok(opening.role === "assistant");
	opening.content.unshift({ type: "text", text: "Here is the first problem." });
	assert.equal(studyObservations(chat, new Map())[0]?.independent, true);
	opening.content.shift();
	chat.messages.unshift({ role: "custom", customType: "graph-context", display: false, id: "goal_marker",
		timestamp: opening.timestamp - 2000, content: "Try the whole task", details: { goalId: goal.id, kind: "attempt" } });
	opening.content.unshift({ type: "text", text: "Use the chain rule." });
	assert.equal(read(), "assisted");
	assert.equal(studyObservations(chat, new Map())[0]?.independent, false);
	opening.content.shift();
	chat.messages.splice(1, 0, { ...opening, id: "msg_early_hint", timestamp: opening.timestamp - 1000, content: [{ type: "text", text: "Use the chain rule." }] });
	assert.equal(read(), "assisted");
	assert.equal(studyObservations(chat, new Map())[0]?.independent, false);
	const lead = chat.messages[1]!;
	assert.ok(lead.role === "assistant");
	for (const reason of ["aborted", "error"] as const) {
		lead.stopReason = reason;
		assert.equal(read(), "assisted");
		assert.equal(studyObservations(chat, new Map())[0]?.independent, false);
	}
	lead.content = [{ type: "toolCall", id: "failed", name: "send_to_user", arguments: { message: "Never delivered" } }];
	assert.equal(read(), "independent");
	chat.messages.splice(1, 1);
	chat.sideChats = structuredClone(cuedCheck.sideChats!);
	chat.sideChats[0]!.messages[1]!.at = new Date(opening.timestamp + 1000).toISOString();
	assert.equal(read(), "assisted");
	assert.equal(studyObservations(chat, new Map())[0]?.independent, false);
	chat.sideChats[0]!.messages[0]!.at = new Date(opening.timestamp + 1000).toISOString();
	chat.sideChats[0]!.messages[1]!.at = new Date(message.timestamp + 1000).toISOString();
	assert.equal(read(), "assisted");
	chat.sideChats[0]!.messages[0]!.at = new Date(message.timestamp + 500).toISOString();
	assert.equal(read(), "independent");
	delete chat.sideChats;
	chat.messages.splice(3, 1);
	assert.equal(read(), "skipped");
	const unsupported = goalView(goal, () => chat, t);
	assert.equal(unsupported.comparison.length, 0);
	assert.equal(unsupported.dueDate, undefined);
	chat.messages.pop();
	assert.equal(read(), "pending");
	const skipped = goalView(goal, () => dismissedPractice, t);
	assert.equal(skipped.attempts[0]?.result, "skipped");
	assert.equal(skipped.comparison.length, 0);
	assert.equal(skipped.dueDate, undefined);
	assert.match(goalPrompt(skipped, link).content, /triple composition/);
	const drilled = goalView({ ...goal, sessions: [{ ...link, kind: "drill" }] }, () => assistedPractice, t);
	assert.match(goalPrompt(drilled, link).content, /compute the rate/);
	assert.equal(drilled.attempts.length, 0);
});

test("moving on preserves a submitted miss for drilling but a plain skip carries no score", () => {
	const chat = structuredClone(assistedPractice);
	const reply = chat.messages[5]!;
	assert.ok(reply.role === "assistant" && reply.content[0]?.type === "toolCall");
	const args = reply.content[0].arguments;
	Object.assign(args, { outcome: "movedOn", missClass: "structural", rung: null, verdict: "Wrong premise" });
	const report = goalView(goal, () => chat, t);
	assert.equal(report.attempts[0]?.result, "missed");
	assert.equal(report.comparison[0]?.count, 1);
	assert.match(goalPrompt(report, { ...link, kind: "drill" }).content, /Wrong premise/);
	assert.equal(studyObservations(chat, new Map())[0]?.focus, "repair");
	assert.match(goalPrompt(report, { ...link, kind: "drill" }).content, /"missClass":"structural"/);
	args.missClass = null;
	args.rung = "R1";
	assert.match(goalPrompt(goalView(goal, () => chat, t), { ...link, kind: "coach" }).content, /"rung":"R1"/);
	args.rung = null;
	assert.equal(goalView(goal, () => chat, t).attempts[0]?.result, "assisted");
	assert.equal(studyObservations(chat, new Map())[0]?.independent, false);
	chat.messages.splice(3, 1);
	assert.equal(goalView(goal, () => chat, t).attempts[0]?.result, "skipped");
	assert.equal(studyObservations(chat, new Map()).length, 0);
});

test("visible references count as help, earlier captions affect freshness, interrupted tasks stay private", async () => {
	const { mobileSession } = await import("../src/server/companion/mobile-session.ts");
	const chat = structuredClone(assistedPractice);
	const pose = chat.messages[0]!;
	const verdict = chat.messages[5]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	assert.ok(verdict.role === "assistant" && verdict.content[0]?.type === "toolCall");
	verdict.content[0].arguments = { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Correct" };
	const interrupted = { ...chat, messages: [{ ...pose, stopReason: "aborted" as const }] };
	assert.deepEqual(mobileSession(interrupted).items, []);
	const hint = { ...pose, id: "hint", content: [{ type: "toolCall" as const, name: "show_image", id: "figure", arguments: { path: "fig.png" } }] };
	const image = { id: "image", role: "toolResult" as const, toolName: "show_image", toolCallId: "figure", timestamp: pose.timestamp + 1,
		content: [], isError: false, details: { snapshotId: "fig", caption: "Use the chain rule." } };
	chat.imageSnapshots = { fig: { mimeType: "image/png", width: 10, height: 10, data: "YWJj" } };
	chat.messages.splice(2, 2, hint, image);
	assert.equal(mobileSession(chat).items.find(i => i.role === "figure")?.text, image.details.caption);
	assert.equal(goalView(goal, () => chat, t).attempts[0]?.result, "assisted");
	assert.equal(studyObservations(chat, new Map())[0]?.independent, false);
	image.isError = true;
	assert.equal(goalView(goal, () => chat, t).attempts[0]?.result, "independent");
	chat.messages.splice(2, 2);
	image.isError = false;
	image.details.caption = String(pose.content[0].arguments.statement);
	image.timestamp = pose.timestamp - 1;
	const coach = { ...chat, id: "chat_extra", messages: [hint, image] };
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "coach", chatId: coach.id }] };
	assert.equal(goalView(linked, id => id === coach.id ? coach : chat, t).attempts[0]?.result, "skipped");
});

test("a coached example earns no fresh-task credit and later coaching leaves earlier evidence intact", () => {
	const coach = structuredClone(assistedPractice);
	coach.id = "chat_example";
	const example = coach.messages[3]!;
	const pose = assistedPractice.messages[0]!;
	assert.ok(example.role === "assistant" && pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	example.content = [{ type: "text", text: "Worked example: " + pose.content[0].arguments.statement + " My solution follows." }];
	coach.messages = [example];
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "coach", chatId: coach.id }] };
	const read = () => goalView(linked, id => id === coach.id ? coach : assistedPractice, t);
	assert.equal(read().attempts[0]?.result, "assisted");
	example.timestamp = pose.timestamp - 1;
	assert.equal(read().attempts[0]?.result, "skipped");
	assert.equal(read().comparison.length, 0);
	assert.doesNotMatch(goalPrompt(read(), link).content, /My solution follows/);
	const trial = structuredClone(assistedPractice);
	example.timestamp = pose.timestamp + 100;
	trial.messages[0]!.goalVisibility = { at: pose.timestamp + 150, parts: {} };
	trial.messages[1]!.timestamp = pose.timestamp + 200;
	const shown = goalView(linked, id => id === coach.id ? coach : trial, t);
	assert.equal(shown.attempts[0]?.posed, pose.timestamp + 200);
	assert.equal(shown.attempts[0]?.result, "skipped");
	assert.equal(shown.comparison.length, 0);
	assert.deepEqual(studyObservations(trial, new Map(), shown.attempts[0]), []);
});

test("coaching side answers affect a matching task only through its final submission", () => {
	const trial = structuredClone(assistedPractice);
	const pose = trial.messages[0]!;
	const answer = trial.messages[4]!;
	const verdict = trial.messages[5]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	assert.ok(verdict.role === "assistant" && verdict.content[0]?.type === "toolCall");
	verdict.content[0].arguments = { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Correct" };
	trial.messages.splice(2, 2);
	const coach = structuredClone(cuedCheck);
	const reply = coach.sideChats![0]!.messages[1]!;
	reply.text = "Example: " + pose.content[0].arguments.statement + " Full explanation.";
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "coach", chatId: coach.id }] };
	const read = () => goalView(linked, id => id === coach.id ? coach : trial, t);
	reply.at = new Date(pose.timestamp - 1).toISOString();
	assert.equal(read().attempts[0]?.result, "skipped");
	reply.at = new Date(answer.timestamp - 1).toISOString();
	assert.equal(read().attempts[0]?.result, "assisted");
	assert.equal(read().comparison[0]?.independent, 0);
	reply.at = new Date(answer.timestamp + 1).toISOString();
	assert.equal(read().attempts[0]?.result, "independent");
	reply.visibleThrough = [[answer.timestamp - 1, 8], [answer.timestamp + 1, reply.text.length]];
	assert.equal(read().attempts[0]?.result, "independent", "the lead-in alone is not the case");
	reply.visibleThrough = [[answer.timestamp - 1, reply.text.length]];
	for (const pending of [true, false]) {
		reply.pending = pending;
		const assessed = read().attempts[0]!;
		assert.equal(assessed.result, "assisted");
		assert.equal(studyObservations(trial, new Map(), assessed)[0]?.independent, false);
	}
});

test("quiz details, options, feedback and drill solutions count only when displayed", () => {
	const trial = structuredClone(assistedPractice);
	const pose = trial.messages[0]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	const drill = structuredClone(assistedPractice);
	drill.id = "chat_early_drill";
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "coach", chatId: cuedCheck.id },
		{ ...link, kind: "drill", chatId: drill.id }] };
	const read = () => goalView(linked, id => id === cuedCheck.id ? cuedCheck : id === drill.id ? drill : trial, t);
	for (const shown of ["For this question, assume both derivatives are nonzero at the point of interest.",
		"The rates are independent", "The intermediate units cancel when the two ratios multiply."]) {
		pose.content[0].arguments.statement = shown;
		assert.equal(read().attempts[0]?.result, "skipped");
	}
	pose.content[0].arguments.statement = "The outer rate at 5 is 10 and the inner rate is 3, so the rate is 30.";
	assert.equal(read().attempts[0]?.result, "assisted", "hidden solution cannot invalidate an earlier attempt");
	for (const m of drill.messages) m.timestamp -= 86400000;
	assert.equal(read().attempts[0]?.result, "skipped");
	pose.content[0].arguments.statement = "Combined the two rates correctly after a cue.";
	assert.equal(read().attempts[0]?.result, "skipped");
	assert.doesNotMatch(goalPrompt(read(), link).content, /outer rate at 5/);
});

test("main coaching counts only text visible by submission, even with an early provider timestamp", () => {
	assert.notEqual(normalizedTask("Calculate 2**3"), normalizedTask("Calculate 23"));
	const trial = structuredClone(assistedPractice);
	const pose = trial.messages[0]!;
	const work = trial.messages[4]!;
	const verdict = trial.messages[5]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	assert.ok(verdict.role === "assistant" && verdict.content[0]?.type === "toolCall");
	verdict.content[0].arguments = { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Correct" };
	trial.messages.splice(2, 2);
	const coach = structuredClone(cuedCheck);
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "coach", chatId: coach.id }] };
	const lead = { ...pose, timestamp: pose.timestamp - 2000, content: [{ type: "text" as const, text: "Consider this example. " }] };
	const answer = { ...lead, content: [{ type: "text" as const, text: lead.content[0]!.text + pose.content[0].arguments.statement }] };
	for (const delta of [-1, 1]) {
		const visibility = new GoalVisibility();
		visibility.observe({ type: "message_update", message: lead }, work.timestamp - 100);
		visibility.observe({ type: "message_end", message: answer }, work.timestamp + delta);
		const expected = delta < 0 ? "assisted" : "independent";
		coach.messages = [];
		const read = (id: string) => id === coach.id ? coach : trial;
		assert.equal(goalView(linked, read, t, id => id === coach.id ? visibility.live() : []).attempts[0]?.result, expected);
		coach.messages = visibility.stamp([answer], 0) as typeof coach.messages;
		assert.equal(goalView(linked, read, t).attempts[0]?.result, expected);
	}
});

test("linked coaching output is visible and counted only after successful delivery", async () => {
	const { projectView } = await import("../src/core/view.ts");
	const { SessionModel } = await import("../components/session-core.ts");
	const trial = structuredClone(assistedPractice);
	const pose = trial.messages[0]!;
	const work = trial.messages[4]!;
	const verdict = trial.messages[5]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	assert.ok(verdict.role === "assistant" && verdict.content[0]?.type === "toolCall");
	verdict.content[0].arguments = { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Correct" };
	trial.messages.splice(2, 2);
	const coach = structuredClone(cuedCheck);
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "coach", chatId: coach.id }] };
	const marker = { role: "custom" as const, customType: "graph-context" as const, display: false, id: "marker", timestamp: 1,
		content: "Draft", details: { goalId: goal.id, kind: "coach" } };
	const output = coach.messages[1]!;
	const ack = coach.messages[2]!;
	assert.ok(output.role === "assistant" && ack.role === "toolResult");
	const text = "Worked example: " + pose.content[0].arguments.statement;
	output.content = [{ type: "toolCall", name: "send_to_user", id: ack.toolCallId, arguments: { message: text } }];
	const live = { inFlight: true, streamingIds: new Set([output.id]), executions: new Map() };
	const shown = () => projectView(coach.messages, live).some(m => m.parts.some(p => p.text === text));
	const read = (id: string) => id === coach.id ? coach : trial;
	const result = (v?: GoalVisibility) => goalView(linked, read, work.timestamp + 100, id => id === coach.id && v ? v.live() : []).attempts[0]?.result;
	for (const delta of [-1, 1]) {
		const desktop = new SessionModel({ chatId: coach.id, initialMessages: [marker] });
		const desktopShows = () => desktop.getState().messages.some(m => m.parts.some(p => p.text === text));
		const v = new GoalVisibility();
		coach.messages = [marker, output];
		v.observe({ type: "message_update", message: output }, pose.timestamp - 5);
		assert.equal(shown(), false);
		assert.equal(result(v), "independent");
		coach.messages = [marker, { ...output, stopReason: "aborted" }];
		assert.equal(shown(), false);
		assert.equal(result(), "independent");
		v.observe({ type: "message_end", message: output }, pose.timestamp - 2);
		desktop.applyWireEvent({ type: "message_end", message: output });
		ack.timestamp = work.timestamp - 50;
		coach.messages = [marker, output, { ...ack, isError: true }];
		assert.equal(shown(), false);
		assert.equal(result(), "independent");
		// Native tool results have no record ID until the batch lands.
		const { id: _id, ...wireAck } = ack;
		const early = { type: "message_end" as const, message: wireAck };
		v.observe(early, ack.timestamp);
		desktop.applyWireEvent(early);
		coach.messages = [marker];
		assert.equal(desktopShows(), false);
		assert.equal(result(v), "independent", "the result is still waiting for a sibling tool");
		const batch = { type: "turn_end" as const, message: output, toolResults: [wireAck] };
		v.observe(batch, work.timestamp + delta);
		desktop.applyWireEvent(batch);
		assert.equal(desktopShows(), true);
		assert.equal(result(v), delta < 0 ? "assisted" : "independent");
		coach.messages = v.stamp([marker, output, ack], 1) as typeof coach.messages;
		assert.equal(shown(), true);
		assert.equal(result(), delta < 0 ? "assisted" : "independent");
	}
	ack.timestamp = pose.timestamp - 1;
	coach.messages = [marker, output, ack]; // Old records have only the result timestamp.
	assert.equal(result(), "skipped");
});

test("linked reference cards and drill reveals agree with live and reloaded evidence", async () => {
	const { projectView } = await import("../src/core/view.ts");
	const trial = structuredClone(assistedPractice);
	const pose = trial.messages[0]!;
	const work = trial.messages[4]!;
	const verdict = trial.messages[5]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	assert.ok(verdict.role === "assistant" && verdict.content[0]?.type === "toolCall");
	verdict.content[0].arguments = { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "Correct" };
	trial.messages.splice(2, 2);
	const text = String(pose.content[0].arguments.statement);
	const drill = structuredClone(assistedPractice);
	drill.id = "chat_reference";
	const marker = { role: "custom" as const, customType: "graph-context" as const, display: false, id: "marker", timestamp: 1,
		content: "Draft", details: { goalId: goal.id, kind: "drill" } };
	const linked: Goal = { ...goal, sessions: [link, { ...link, kind: "drill", chatId: drill.id }] };
	const score = (v?: GoalVisibility) => goalView(linked, id => id === drill.id ? drill : trial, work.timestamp + 100,
		id => id === drill.id && v ? v.live() : []).attempts[0]?.result;
	const time = work.timestamp - 50;
	for (const name of ["read", "ls", "find", "grep", "list_sessions", "list_propositions"]) {
		const call: typeof pose = { ...pose, content: [{ type: "toolCall" as const, name, id: "ref", arguments: { path: "example" } }] };
		const ack = { id: "answer", role: "toolResult" as const, toolName: name, toolCallId: "ref", isError: false, timestamp: time,
			content: [], details: { text } };
		const live: LiveTurnState = { inFlight: true, streamingIds: new Set([call.id]), executions: new Map([["ref", { isError: false, output: ack.details }]]) };
		const projected = (): LhViewPart | undefined => projectView(drill.messages, live).flatMap(m => m.parts).find(p => p.type === "tool-" + name);
		drill.messages = [call];
		assert.deepEqual(projected()?.output, ack.details, "ordinary cards keep immediate results");
		for (const delta of [-1, 1]) {
			drill.messages = [marker, call];
			const v = new GoalVisibility();
			v.observe({ type: "tool_execution_end", toolCallId: "ref", toolName: name, result: ack, isError: false }, time);
			assert.equal(projected()?.output, undefined);
			assert.equal(projected()?.input, undefined);
			assert.equal(score(v), "independent");
			v.observe({ type: "turn_end", message: call, toolResults: [ack] }, work.timestamp + delta);
			const expected = delta < 0 ? "assisted" : "independent";
			assert.equal(score(v), expected);
			drill.messages = v.stamp([marker, call, ack], 1) as typeof drill.messages;
			assert.deepEqual(projected()?.output, ack.details);
			assert.equal(score(), expected);
		}
	}
	const history = structuredClone(assistedPractice.messages);
	const task = history[0]!;
	const done = history[5]!;
	const ack = history[6]!;
	assert.ok(task.role === "assistant" && task.content[0]?.type === "toolCall" && done.role === "assistant" && ack.role === "toolResult");
	task.content[0].arguments.statement = "Do a different drill";
	task.content[0].arguments.modelSolution = text;
	drill.messages = [marker, ...history.slice(0, 5)];
	const v = new GoalVisibility(drill.messages);
	assert.equal(score(v), "independent");
	v.observe({ type: "turn_end", message: done, toolResults: [{ ...ack, isError: true }] }, time - 1);
	assert.equal(score(v), "independent");
	v.observe({ type: "turn_end", message: done, toolResults: [ack] }, time);
	assert.equal(score(v), "assisted");
	drill.messages = v.stamp([...drill.messages, done, ack], drill.messages.length) as typeof drill.messages;
	assert.equal(score(), "assisted");
});

test("strategy groups separate later attempts and count only observed independent outcomes", () => {
	const day = 86400000;
	const first = { id: crypto.randomUUID(), at: t, result: "missed" as const, evidence: "Private review", strategy: "Sketch" };
	const draft = { ...goal, sessions: [], attempts: [first] };
	assert.equal(goalView(draft, () => null, t + 7 * day - 1).ready, false);
	assert.equal(goalView(draft, () => null, t + 7 * day).ready, true);
	const second = { ...first, id: crypto.randomUUID(), at: t + 8 * day, strategy: "sketch", result: "independent" as const };
	const report = goalView({ ...draft, attempts: [first, second] }, () => null, t + 9 * day);
	assert.equal(report.attempts[0]?.gapHours, undefined);
	assert.deepEqual(report.comparison, [{ strategy: "Sketch", source: "Self-report", count: 2, independent: 1, delayed: 0, retained: 0 }]);
	assert.doesNotMatch(goalPrompt(report, link).content, /Private review/);
});

test("the prepared goal reaches the practice tutor and a fresh unaided answer appears on mobile", async () => {
	process.env.OPENROUTER_API_KEY = "fixture";
	const { createFauxCore, fauxAssistantMessage, fauxToolCall, fauxText } = await import("@earendil-works/pi-ai");
	const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { runningTurn } = await import("../src/server/turn-runs.ts");
	const { mobileInput, mobileSession, revision } = await import("../src/server/companion/mobile-session.ts");
	stores.settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } } });
	const created = await (await post({ op: "create", revision: (await (await GET()).json()).revision, ...definition })).json();
	const { chatId } = await (await post({ op: "start", revision: created.revision, id: created.selected, kind: "attempt", strategy: "Outline", focus: "" })).json();
	const current = () => stores.chatStore.getChat(chatId)!;
	const faux = createFauxCore({});
	let received = false;
	faux.setResponses([
		context => {
			received = JSON.stringify(context.messages).includes(definition.criteria);
			return fauxAssistantMessage([fauxToolCall("problem", { statement: "Assess this cohort study", mode: "composition", modelSolution: "Private reference" }, { id: "p" })], { stopReason: "toolUse" });
		},
		() => fauxAssistantMessage([fauxToolCall("conclude", { outcome: "solved", verdict: "Justified", rung: null, missClass: null, retest: false }, { id: "c" })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage([fauxText("Good work.")]),
	]);
	async function turn(action: string, text: string) {
		const input = mobileInput(current(), { action, text, target: "p", revision: revision(current()) });
		assert.ok(input);
		const response = await handleChatInput(chatId, input, opts => createPracticeAgent({ chatId, chatStore: stores.chatStore },
			{ ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
		if (!response.ok) assert.fail(await response.text());
		const live = runningTurn(chatId);
		if (live) await new Response(live.subscribe()).text();
	}
	await turn("text", mobileSession(current()).starter!);
	assert.ok(received);
	assert.equal(mobileSession(current()).problem?.id, "p");
	const tools = await import("../src/agent/tools/practice.ts");
	const premature = tools.concludeTool(tools.createPracticeGate({ chatId, chatStore: stores.chatStore }));
	assert.ok((await premature.execute("early", { outcome: "solved", rung: null, missClass: null, retest: false, verdict: "OK" })).isError);
	assert.doesNotMatch(JSON.stringify(await (await get()).json()), /Private reference/);
	await turn("thinking", "The design leaves confounding open.");
	const result = (await (await get()).json()).goals[0];
	assert.equal(result.attempts[0].result, "independent");
	assert.equal(result.comparison[0].independent, 1);
	assert.equal(result.pending, undefined);
	const next = await (await post({ op: "start", revision: (await (await GET()).json()).revision, id: result.id, kind: "attempt", strategy: "", focus: "" })).json();
	const { createPracticeGate, admitPracticeProblem } = await import("../src/agent/tools/practice.ts");
	const gate = createPracticeGate({ chatId: next.chatId, chatStore: stores.chatStore });
	assert.ok(admitPracticeProblem(gate, { statement: "ASSESS this  cohort study" })?.isError);
	assert.equal(admitPracticeProblem(gate, { statement: "Assess a new trial" }), undefined);
	// Replay a cross-device coaching response that streamed during the task
	// but finished saving after grading. Both reports use the same outcome.
	const coach = await (await post({ op: "start", revision: next.revision, id: result.id, kind: "coach", strategy: "", focus: "" })).json();
	const side = structuredClone(cuedCheck.sideChats!);
	const reply = side[0]!.messages[1]!;
	const work = current().messages.find(m => m.role === "custom" && m.customType === "practice-thinking")!;
	reply.at = new Date(work.timestamp + 5000).toISOString();
	reply.text = "Example: Assess this *cohort* study. My solution follows.";
	reply.visibleThrough = [[work.timestamp, reply.text.length]];
	stores.chatStore.updateSideChats(coach.chatId, () => side);
	const { studyEvidence } = await import("../src/server/study.ts");
	const reviewed = (await (await get()).json()).goals[0].attempts.find((a: { chatId: string }) => a.chatId === chatId);
	assert.equal(reviewed.result, "assisted");
	assert.equal(studyEvidence().events.find(e => e.chatId === chatId)?.independent, false);
});


test("a report during an open retry cannot change its observed delay", () => {
	const day = 86400000;
	const first = { id: crypto.randomUUID(), at: t, result: "missed" as const, evidence: "First try", strategy: "" };
	const chat = structuredClone(assistedPractice);
	for (const [i, message] of chat.messages.entries()) message.timestamp = t + 8 * day + i * day / 3;
	chat.messages[0]!.goalVisibility = { at: t + 8 * day, parts: {} };
	chat.messages[0]!.timestamp = t + 6 * day;
	chat.messages[1]!.timestamp = t + 8 * day;
	const earlier = structuredClone(assistedPractice);
	earlier.id = "chat_earlier";
	for (const [i, message] of earlier.messages.entries()) message.timestamp = t - (6 - i) * 1000;
	const pose = earlier.messages[0]!;
	assert.ok(pose.role === "assistant" && pose.content[0]?.type === "toolCall");
	pose.content[0].arguments.statement = "Assess a different paper";
	const report = goalView({ ...goal, sessions: [{ ...link, chatId: earlier.id, strategy: "" }, link],
		attempts: [{ ...first, at: t + 9 * day }] }, id => id === earlier.id ? earlier : chat, t + 10 * day);
	assert.equal(report.attempts[0]?.gapHours, 192);
	assert.equal(report.comparison[0]?.delayed, 1);
});

test("goal defaults follow new attempts, drills and coaching across devices without changing prior chats", async () => {
	const directory = { path: path.join(fs.realpathSync(root), "Papers"), directory: true };
	fs.mkdirSync(directory.path);
	const file = { path: path.join(directory.path, "Study.md"), directory: false };
	fs.writeFileSync(file.path, "Study design");
	const revision = (await (await GET()).json()).revision;
	const create = { op: "create", revision, ...definition };
	assert.equal((await post({ ...create, sources: Array(65).fill(file) })).status, 400);
	assert.equal((await post({ ...create, sources: [{ ...file, path: "../notes" }] })).status, 409);
	assert.equal((await post({ ...create, sources: [{ ...file, directory: true }] })).status, 409);
	const created = await (await post({ ...create, sources: [file, directory, file] })).json();
	const id = created.selected;
	const defaults = [file, directory];
	assert.deepEqual(created.goals[0].sources, defaults);
	const start = { op: "start", id, kind: "attempt", strategy: "", focus: "" };
	const first = await (await post({ ...start, revision: created.revision })).json();
	assert.deepEqual(stores.chatStore.getChat(first.chatId)?.lessonSources, defaults);
	fs.unlinkSync(file.path);
	const offline = await (await GET()).json();
	assert.deepEqual(offline.goals[0].unavailable, [file.path]);
	const coach = await (await post({ ...start, revision: first.revision, kind: "coach" })).json();
	assert.deepEqual(stores.chatStore.getChat(coach.chatId)?.lessonSources, [directory]);
	const edit = (revision: string, sources: unknown[]) => POST(new Request(url, { method: "POST",
		headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "sources", revision, id, sources }) }));
	assert.equal((await edit(first.revision, [])).status, 409);
	const saved = await (await edit(coach.revision, [file])).json();
	assert.deepEqual(saved.goals[0].unavailable, [file.path]);
	fs.writeFileSync(file.path, "Restored");
	const drill = await (await post({ ...start, revision: saved.revision, kind: "drill", focus: "Bias" })).json();
	assert.deepEqual(stores.chatStore.getChat(drill.chatId)?.lessonSources, [file]);
	const cleared = await (await edit(drill.revision, [])).json();
	assert.deepEqual((await (await get()).json()).goals[0].sources, []);
	const resumed = await (await post({ ...start, revision: cleared.revision })).json();
	assert.equal(resumed.chatId, first.chatId);
	assert.deepEqual(stores.chatStore.getChat(first.chatId)?.lessonSources, defaults);
	const race = await Promise.all([edit(cleared.revision, [file]), edit(cleared.revision, [directory])]);
	assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
});

test("the real practice tutor can inspect nested goal sources and dispatch PDFs only with attached material", async () => {
	const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
	const { createFauxCore } = await import("@earendil-works/pi-ai");
	const faux = createFauxCore({});
	const directory = path.join(fs.realpathSync(root), "Operating systems");
	const slides = path.join(directory, "Slides");
	fs.mkdirSync(slides, { recursive: true });
	const pdf = path.join(slides, "Lecture.pdf");
	fs.writeFileSync(pdf, "PDF job admission fixture");
	fs.writeFileSync(path.join(slides, "Notes.md"), "scheduling");
	let { revision } = await (await get()).json();
	for (const attached of [true, false]) {
		const sources = attached ? [{ path: directory, directory: true }] : [];
		const created = await (await post({ op: "create", revision, ...definition, sources })).json();
		revision = created.revision;
		for (const kind of ["attempt", "drill"]) {
			const started = await (await post({ op: "start", revision, id: created.selected, kind, strategy: "", focus: "Scheduling" })).json();
			const { chatId } = started;
			revision = started.revision;
			const chat = stores.chatStore.getChat(chatId)!;
			const jobs: string[] = [];
			const agent = createPracticeAgent({
				chatId, chatStore: stores.chatStore,
				jobs: { chatId, jobStore: stores.jobStore, spawn: job => jobs.push(job.kind), searchAvailable: () => true },
			}, { chatId, lessonSources: chat.lessonSources, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
			const tools = new Map(agent.state.tools.map(tool => [tool.name, tool]));
			assert.deepEqual([...tools.keys()].sort(), attached
				? ["conclude", "find", "grep", "ls", "pdf", "problem", "read"] : ["conclude", "problem"]);
			if (!attached) continue;
			assert.ok(agent.state.systemPrompt.includes(JSON.stringify(directory)));
			const list = await tools.get("ls")!.execute("list", { path: directory });
			assert.match(JSON.stringify(list.content), /Slides/);
			const found = await tools.get("find")!.execute("find", { path: directory, pattern: "**/*.pdf" });
			assert.match(JSON.stringify(found.content), /Lecture\.pdf/);
			const notes = await tools.get("read")!.execute("read", { path: path.join(slides, "Notes.md") });
			assert.match(JSON.stringify(notes.content), /scheduling/);
			await tools.get("pdf")!.execute("pdf", { path: pdf, question: "Which topics are covered?" });
			assert.deepEqual(jobs, ["pdf"]);
		}
	}
});
