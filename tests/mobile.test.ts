import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { newAnswerResult, newThinkingMessage, newUserMessage } from "../src/core/native-messages.ts";
import { mobileAuthorized, companionAuthorized, hashCompanionToken } from "../src/server/companion/access.ts";
import { MobilePairing } from "../src/server/companion/mobile-pairing.ts";
import { buildSubagentSteer, type DemoResult, type VisualResult } from "../src/core/contracts/jobs.ts";
import { studyObservations, studyReport } from "../src/core/study.ts";
import { mobileSession, mobileInput, revision } from "../src/server/companion/mobile-session.ts";

test("pairing is single-use, throttled, bound to the owner, and separate from the notebook", () => {
	const pairing = new MobilePairing();
	const notebook = "n".repeat(43);
	const c = { enabled: true, ownerLogin: "owner", tokenHash: hashCompanionToken(notebook) };
	const code = pairing.issue(c)!;
	const token = pairing.redeem(c, code)!;
	assert.ok(token);
	assert.equal(pairing.redeem(c, code), undefined);
	const saved = { ...c, mobileHashes: [hashCompanionToken(token)] };
	const h = new Headers({ "tailscale-user-login": "OWNER", "x-learnharness-mobile": token });
	assert.ok(mobileAuthorized(h, saved));
	assert.ok(!mobileAuthorized(h, c));
	assert.ok(!mobileAuthorized(h, { ...saved, enabled: false }));
	assert.ok(!companionAuthorized(h, saved, true));
	h.set("x-learnharness-companion", notebook);
	h.set("x-learnharness-mobile", notebook);
	assert.ok(companionAuthorized(h, saved, true));
	assert.ok(!mobileAuthorized(h, saved));
	h.set("x-learnharness-mobile", token);
	h.set("tailscale-user-login", "other");
	assert.ok(!mobileAuthorized(h, saved));
	const fresh = pairing.issue(c);
	for (let i = 0; i < 5; i++) pairing.redeem(c, "wrong");
	assert.equal(pairing.redeem(c, fresh), undefined);
	const rotated = pairing.issue(c);
	assert.equal(pairing.redeem({ ...c, tokenHash: "another" }, rotated), undefined);
});

function lesson(tool: string, args: Parameters<typeof fauxToolCall>[1]) {
	return { id: "session", title: "Test", createdAt: "", updatedAt: "", messages: [
		newUserMessage("Teach me"),
		{ ...fauxAssistantMessage([fauxToolCall(tool, args, { id: "one" })], { stopReason: "toolUse" }), id: "msg" },
	] } as ChatRecord;
}

test("the live mobile plan uses desktop check positions and exposes only labels and connections", () => {
	const chat = lesson("plan_init", {});
	assert.equal(mobileSession(chat).plan, undefined);
	const tree = {
		version: 1,
		nodes: ["a", "b", "c"].map(id => ({ id, title: id.toUpperCase(), summary: "private" })),
		edges: [{ from: "a", to: "b" }, { from: "a", to: "c" }],
	};
	chat.tree = tree;
	chat.messages.push({ id: "result", role: "toolResult", toolCallId: "one", toolName: "plan_init",
		isError: false, timestamp: 1, content: [], details: { ok: true, tree } });
	assert.deepEqual(mobileSession(chat).plan?.nodes.map(n => n.status), ["upcoming", "upcoming", "upcoming"]);
	for (const nodeId of ["a", "b"]) {
		const call = fauxToolCall("quiz", { nodeId, question: "Test", correctAnswer: "hidden" }, { id: nodeId });
		chat.messages.push({ ...fauxAssistantMessage([call], { stopReason: "toolUse" }), id: "msg-" + nodeId });
	}
	const plan = mobileSession(chat).plan;
	assert.deepEqual(plan?.nodes.map(n => n.status), ["visited", "current", "upcoming"]);
	assert.deepEqual(plan?.edges, tree.edges);
	assert.doesNotMatch(JSON.stringify(plan), /private|hidden/);
	const before = revision(chat);
	chat.tree.version++;
	assert.notEqual(revision(chat), before);
});

test("a mobile quiz is graded on the host and hidden feedback appears only after answering", () => {
	const chat = lesson("probe", { question: "2+2?", options: [{ label: "3" }, { label: "4" }], correctAnswer: "4", explanation: "hidden feedback" });
	const s = mobileSession(chat);
	assert.equal(s.question?.options.length, 2);
	assert.doesNotMatch(JSON.stringify(s), /hidden feedback|correctIndices|correctAnswer/);
	const req = { revision: s.revision, target: "one", action: "answer", values: ["4"], confidence: 90 };
	for (const change of [{ values: ["3", "4"] }, { target: "two" }, { values: ["5"] }, { action: "text", text: "skip" }, { revision: "stale" }]) {
		assert.equal(mobileInput(chat, { ...req, ...change }), undefined);
	}
	const input = mobileInput(chat, { ...req, correct: false });
	assert.ok(input?.type === "answer");
	assert.equal(input.answer.correct, true);
	assert.equal(input.answer.confidence, 90);
	chat.messages.push(newAnswerResult("one", "probe", input.answer));
	assert.equal(mobileInput(chat, req), undefined);
	assert.deepEqual(mobileSession(chat).items.slice(-2), [
		{ role: "feedback", text: "Correct" },
		{ role: "feedback", text: "hidden feedback", feedback: { id: "msg:0", kind: "why" } },
	]);
});

test("only the submitted model answer folds, including when a score arrives later", () => {
	const chat = lesson("explain", { type: "check", nodeId: "a", question: "Explain it", correctAnswer: "Model text" });
	assert.doesNotMatch(JSON.stringify(mobileSession(chat)), /Model text/);
	const input = mobileInput(chat, { revision: revision(chat), action: "answer", target: "one", text: "My attempt" });
	assert.ok(input?.type === "answer");
	const result = newAnswerResult("one", "explain", input.answer);
	chat.messages.push(result);
	const expected = { role: "feedback", text: "Model text", feedback: { id: "msg:0", kind: "answer" } };
	assert.deepEqual(mobileSession(chat).items.at(-1), expected);
	chat.messages.push({ role: "toolResult", id: "grade", toolCallId: "g", toolName: "grade_recall", isError: false,
		timestamp: result.timestamp + 1, content: [], details: { answerId: result.id, grade: "partial", scorePercent: 50 } });
	assert.deepEqual(mobileSession(chat).items.slice(-2), [{ role: "feedback", text: "Tutor score 50%" }, expected]);
});

test("confidence history excludes predictions, never equates plan ids with graph ids and ignores ambiguous anchors", () => {
	const args = { type: "check", nodeId: "plan", testedStatement: "Two plus two makes four.", question: "2+2?", options: [{ label: "3" }, { label: "4" }], correctAnswer: "4", explanation: "hidden feedback" };
	const chat = lesson("quiz", args);
	const answer = mobileInput(chat, { revision: revision(chat), target: "one", action: "answer", values: ["3"], confidence: 90 });
	assert.ok(answer?.type === "answer");
	chat.messages.push(newAnswerResult("one", "quiz", answer.answer));
	const timeline = studyObservations(chat, new Map([["Two plus two makes four.", ["abc"]]]));
	assert.equal(timeline.length, 1);
	assert.deepEqual(timeline[0]?.concepts, ["abc"]);
	assert.equal(timeline[0]?.focus, "repair");
	assert.equal(studyReport([], [], timeline, new Set()).misses, 1);
	assert.deepEqual(studyObservations(chat, new Map([["Two plus two makes four.", ["abc","xyz"]]]))[0]?.concepts, []);
	const prediction = lesson("quiz", { ...args, type: "predict" });
	prediction.messages.push(newAnswerResult("one", "quiz", answer.answer));
	assert.deepEqual(studyObservations(prediction, new Map()), []);
});

test("mixed practice excludes today's cards and re-entry without changing recorded attempts", () => {
	const nodes = ["a","b","c","d"].map(id => ({ id, name: id, statement: id, aliases: [], createdAt: "",
		provenance: [{ chatId: "chat_" + id, messageId: "m" }] }));
	const report = studyReport(nodes, [], [{ at: Date.now(), chatId: "chat_b", concepts: ["b"], mode: "reentry", label: "Held", detail: "" }],
		new Set(nodes.map(n => "chat_" + n.id)), new Set(["a"]));
	assert.deepEqual(report.mix, ["c","d"]);
	assert.equal(report.timeline.length, 1);
});

test("a submitted recall advances to contrast, while hints and retests prevent an independent label", () => {
	const chat = lesson("problem", { statement: "Recall", target: ["p"], mode: "recall", modelSolution: "private" });
	chat.kind = "practice";
	const response = { outcome: "solved", rung: null, missClass: null, verdict: "Fine", retest: false };
	chat.messages.push({ id: "ack", role: "toolResult", toolCallId: "one", toolName: "problem", isError: false, timestamp: 1, content: [] },
		newThinkingMessage("one", "My answer"),
		{ ...fauxAssistantMessage([fauxToolCall("conclude", response, { id: "finish" })], { stopReason: "toolUse" }), id: "done" },
		{ id: "settled", role: "toolResult", toolCallId: "finish", toolName: "conclude", isError: false, timestamp: 2, content: [] });
	const observed = () => studyObservations(chat, new Map())[0];
	assert.equal(observed()?.focus, "contrast");
	assert.equal(observed()?.independent, true);
	chat.messages[3] = newThinkingMessage("one", "", [{ type: "image", mimeType: "image/png", data: "not-shared" }]);
	assert.equal(observed()?.independent, true);
	assert.doesNotMatch(JSON.stringify(observed()), /not-shared/);
	const done = chat.messages.at(-2);
	assert.ok(done?.role === "assistant" && done.content[0]?.type === "toolCall");
	done.content[0].arguments.retest = true;
	assert.equal(observed()?.independent, false);
	done.content[0].arguments.retest = false;
	chat.messages.splice(-2, 0, { ...fauxAssistantMessage([{ type: "text", text: "Hint" }]), id: "hint" });
	assert.equal(observed()?.independent, false);
});

test("reconstruction answers are recorded as ungraded lesson evidence", () => {
	const chat = lesson("ask_user_question", { question: "Rebuild it", reconstruction: true });
	const input = mobileInput(chat, { revision: revision(chat), action: "answer", target: "one", text: "My reconstruction" });
	assert.ok(input?.type === "answer");
	chat.messages.push(newAnswerResult("one", "ask_user_question", input.answer));
	const [entry] = studyObservations(chat, new Map());
	assert.equal(entry?.mode, "reconstruction");
	assert.equal(entry?.correct, undefined);
});

test("only displayed image snapshots reach mobile, without local paths", () => {
	const chat = lesson("show_image", { path: "hidden.jpg" });
	chat.imageSnapshots = { abc: { data: "YWJj", mimeType: "image/png", width: 10, height: 10 },
		other: { data: "hidden", mimeType: "image/jpeg", width: 20, height: 20 } };
	chat.messages.push({ id: "shown", role: "toolResult", toolCallId: "one", toolName: "show_image", isError: false,
		timestamp: 1, content: [], details: { snapshotId: "abc", path: "hidden.jpg", caption: "Figure" } });
	const session = mobileSession(chat);
	assert.equal(session.items.at(-1)?.image, "data:image/png;base64,YWJj");
	assert.doesNotMatch(JSON.stringify(session), /hidden/);
});

test("finished demos and figures reach mobile without the builder's notes", () => {
	const chat = lesson("ask_user_question", { question: "Ready?" });
	const deliver = (id: string, kind: "demo" | "visual", result: DemoResult | VisualResult) =>
		chat.messages.push(buildSubagentSteer({ id, kind, toolCallId: id }, result));
	deliver("d1", "demo", { title: "Page replacement", html: "<!doctype html><head></head><body>Demo</body>", tested: true, notes: "private notes" });
	deliver("d2", "demo", { title: "Broken", html: "", tested: true, notes: "FAILED: private notes" });
	deliver("v1", "visual", { svg: '<svg width="10"><text>a&nbsp;b</text></svg>', notes: "private notes" });
	deliver("v2", "visual", { svg: "<svg/>", image: { path: "/private/photo.jpg", snapshotId: "gone" } });
	const { items } = mobileSession(chat);
	const [demo, figure, ...rest] = items.filter(i => i.role === "demo" || i.role === "figure");
	assert.equal(rest.length, 0);
	assert.equal(demo?.text, "Page replacement");
	assert.equal(demo?.demo?.id, "steer_d1");
	assert.match(demo?.demo?.html ?? "", /<meta name="viewport"[^>]*><\/head><body>Demo<script>/);
	assert.equal(decodeURIComponent(figure?.image?.split(",")[1] ?? ""), '<svg xmlns="http://www.w3.org/2000/svg" width="10"><text>a&#160;b</text></svg>');
	assert.doesNotMatch(JSON.stringify(items), /private/);
});

test("practice submissions match the active problem and hide its solution", () => {
	const chat = lesson("problem", { statement: "Prove it", modelSolution: "hidden solution" });
	chat.kind = "practice";
	chat.messages.push({ id: "ack", role: "toolResult", toolCallId: "one", toolName: "problem", isError: false, timestamp: 1, content: [] });
	const s = mobileSession(chat);
	assert.equal(s.problem?.statement, "Prove it");
	assert.doesNotMatch(JSON.stringify(s), /hidden solution/);
	const req = { action: "thinking", text: "My work", revision: revision(chat), target: "one" };
	assert.equal(mobileInput(chat, req)?.type, "thinking");
	assert.equal(mobileInput(chat, { ...req, action: "next" }), undefined);
	assert.equal(mobileInput(chat, { ...req, target: "other" }), undefined);
});
