import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { newAnswerResult, newUserMessage } from "../src/core/native-messages.ts";
import { mobileAuthorized, companionAuthorized, hashCompanionToken } from "../src/server/companion/access.ts";
import { MobilePairing } from "../src/server/companion/mobile-pairing.ts";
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
	assert.match(JSON.stringify(mobileSession(chat)), /hidden feedback/);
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
