import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { reasoningAttempt, reasoningKey, reasoningQueue, reviewDate, reviewDay, type ReasoningAttempt } from "../src/core/spaced-reasoning.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_POSE_UNSYNCHRONIZED, antigravityPoseErrorId } from "../src/core/contracts/antigravity.ts";
import { mobileInput, mobileSession, revision } from "../src/server/companion/mobile-session.ts";
import { concludedByDismissalPair, newProblemDismissedMarker, newUserMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { inputAppends } from "../src/core/input-events.ts";

const start = new Date(2026, 2, 26, 19).getTime();
const createdAt = new Date(start).toISOString();
const provenance = [{ chatId: "chat_lesson", messageId: "message" }];
const chain = { id: "arg_1", premises: ["n_a", "n_b"], conclusion: "n_c", createdAt, provenance };
const nodes = new Map(["n_a", "n_b", "n_c"].map(id =>
	[id, { id, name: id, statement: "Private principle " + id, aliases: [], createdAt, provenance }]));
const taught = new Set(["chat_lesson"]);
const day = (n: number) => reviewDay(start, n);
const attempt = (n: number, outcome: "independent" | "assisted" | "skipped" = "independent"): ReasoningAttempt =>
	({ id: "review" + n, started: day(n), chainId: reasoningKey(chain), result: { at: day(n), outcome } });

test("deleting an earlier assertion preserves in-progress and completed reviews of a surviving chain", () => {
	const survivor = { ...chain, id: "arg_survivor", premises: [...chain.premises].reverse() };
	assert.equal(reasoningQueue([survivor], nodes, taught, [attempt(2)], day(3)).nextDue, day(6));
	const active = { ...attempt(2), result: undefined };
	assert.equal(reasoningQueue([survivor], nodes, taught, [active], day(3)).first?.active, active.id);
	assert.notEqual(reasoningKey(chain), reasoningKey({ ...chain, conclusion: "n_a", premises: ["n_b", "n_c"] }));
});

test("calendar gaps, monthly cap, assisted reset, and skips never advance", () => {
	assert.equal(reviewDate(day(4)), "2026-03-30");
	const past: ReasoningAttempt[] = [];
	for (const date of [2, 6, 13, 29, 59, 89]) {
		assert.equal(reasoningQueue([chain], nodes, taught, past, day(date - 1)).nextDue, day(date));
		assert.equal(reasoningQueue([chain], nodes, taught, past, day(date)).first?.chain.id, chain.id);
		past.push(attempt(date));
	}
	past.push(attempt(119, "skipped"), attempt(120));
	assert.equal(reasoningQueue([chain], nodes, taught, past, day(120)).nextDue, day(150));
	past.push(attempt(150, "assisted"));
	assert.equal(reasoningQueue([chain], nodes, taught, past, day(150)).nextDue, day(151));
	past.push(attempt(151));
	assert.equal(reasoningQueue([chain], nodes, taught, past, day(151)).nextDue, day(155));
});

test("live lesson provenance only, due before five fresh, count introductions once and resume before anything else", () => {
	const chains = Array.from({ length: 10 }, (_, n) => n === 1 ? chain : ({ ...chain, id: "arg_" + n, conclusion: "other_" + n }));
	const all = new Map(nodes);
	for (const c of chains) all.set(c.conclusion, { ...nodes.get("n_c")!, id: c.conclusion });
	const past = [attempt(2)];
	const queue = () => reasoningQueue(chains, all, taught, past, day(9));
	assert.equal(queue().first?.chain.id, chain.id);
	assert.equal(queue().fresh, 5);
	assert.equal(queue().due, 1);
	for (let i = 2; i < 7; i++) past.push({ ...attempt(9, "skipped"), chainId: reasoningKey(chains[i]!) });
	assert.equal(queue().fresh, 0);
	assert.equal(reasoningQueue(chains, all, taught, past, day(10)).fresh, 4);
	past.push({ id: "pending", chainId: reasoningKey(chains[7]!), started: day(9) });
	assert.equal(queue().first?.active, "pending");
	assert.equal(reasoningQueue(chains, nodes, new Set(["src_notes"]), past, day(9)).first, undefined);
	assert.equal(reasoningQueue(chains, new Map(), taught, past, day(9)).first, undefined);
});

test("real store, scripted tutor, desktop and mobile join one review, hide targets and settle once", async t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-spaced-"));
	process.env.LH_DATA_DIR = dir;
	process.env.OPENROUTER_API_KEY = "fixture";
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { PATHS } = await import("../config.ts");
	assert.equal(PATHS.data, dir, "isolate fixtures from the real store");
	const { stores } = await import("../src/server/stores.ts");
	const { startReasoning, reasoningLibrary } = await import("../src/server/spaced-reasoning.ts");
	const { handleChatInput } = await import("../src/server/chat-handler.ts");
	const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
	const { runningTurn, rememberTurnFailure, clearTurnFailure } = await import("../src/server/turn-runs.ts");
	const { admitPracticeProblem, createPracticeGate } = await import("../src/agent/tools/practice.ts");
	const { mobilePost, mobileGet } = await import("../src/server/companion/mobile-api.ts");
	const { companionStore } = await import("../src/store/companion.ts");
	const { hashCompanionToken } = await import("../src/server/companion/access.ts");
	const { chatStore, graphStore } = stores;
	const lesson = chatStore.createChat("Lesson");
	stores.settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } } });
	for (const node of nodes.values()) graphStore.appendNode(node);
	const old = new Date(Date.now() - 10 * 86400000).toISOString();
	graphStore.appendChain({ ...chain, createdAt: old, provenance: [{ chatId: "src_notes", messageId: "" }] });
	assert.equal(reasoningLibrary().status.fresh, 0);
	for (const id of ["arg_2", "arg_3"]) graphStore.appendChain({ ...chain, id, createdAt: old, provenance: [{ chatId: lesson.id, messageId: "m" }] });
	const { status } = reasoningLibrary();
	assert.equal(status.fresh, 1);
	const token = "t".repeat(43);
	companionStore.writeConfig({ enabled: true, ownerLogin: "test", mobileHashes: [hashCompanionToken(token)] });
	const headers = { "tailscale-user-login": "test", "x-learnharness-mobile": token };
	const api = "http://localhost/api/mobile";
	assert.equal((await mobileGet(new Request(api))).status, 403);
	const library = await (await mobileGet(new Request(api, { headers }))).json();
	assert.equal(library.reasoning.token, status.token);
	assert.doesNotMatch(JSON.stringify(library), /Private|n_a|arg_1/);
	const faux = createFauxCore({});
	const pose = { mode: "composition", statement: "Fresh example", target: [...nodes.keys()], modelSolution: "Private solution" };
	const conclude = { outcome: "solved", verdict: "Correct", rung: null, missClass: null, retest: false };
	faux.setResponses([
		context => {
			const prompt = getCurrentSystemPrompt(context.messages);
			assert.match(prompt, /Keep four dimensions separate/);
			assert.match(prompt, /only have this exchange/);
			assert.match(prompt, /hidden target or solution/);
			assert.doesNotMatch(prompt, /query_sessions|grep_sessions/);
			assert.ok(!getCurrentTools(context.messages).some(tool => ["query_sessions", "grep_sessions"].includes(tool.name)));
			return fauxAssistantMessage([fauxToolCall("problem", pose, { id: "p" })], { stopReason: "toolUse" });
		},
		() => fauxAssistantMessage([fauxToolCall("conclude", conclude, { id: "c" })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage([fauxText("Good work.")]),
	]);
	const run: typeof handleChatInput = async (id, input) => {
		const res = await handleChatInput(id, input, opts => createPracticeAgent({ chatId: id, chatStore, graphNodes: () => [...nodes.values()] },
			{ ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
		if (!res.ok) assert.fail(await res.text());
		const turn = runningTurn(id);
		if (turn) await new Response(turn.subscribe()).text();
		return res;
	};
	const pending = startReasoning(status.token, run);
	assert.equal((await startReasoning(status.token, run)).status, 409);
	const { id } = await pending;
	assert.ok(id);
	const current = () => chatStore.getChat(id)!;
	const active = current();
	// Removing the first, imported source changes the canonical assertion id.
	graphStore.rewriteLedgers({ chains: graphStore.readChains().slice(1) });
	assert.equal(reasoningLibrary().first?.active, id);
	const blocked = structuredClone(active.messages);
	const owner = blocked.find(m => m.role === "assistant");
	assert.ok(owner && owner.role === "assistant");
	owner.provider = ANTIGRAVITY_PROVIDER;
	chatStore.saveMessages(id, blocked);
	rememberTurnFailure(id, "failed", [{ messageId: owner.id, errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED, pose: true }]);
	const sessionUrl = api + "?id=" + id;
	const live = await (await mobileGet(new Request(sessionUrl, { headers }))).json();
	assert.equal(live.revision, revision(current()));
	assert.equal(live.reasoning, "blocked");
	assert.equal(live.problem, undefined);
	const poll = new Request(sessionUrl + "&busy=false&failed=true&revision=" + encodeURIComponent(live.revision), { headers });
	assert.equal((await mobileGet(poll)).status, 204);
	clearTurnFailure(id);
	blocked.push({ ...owner, id: antigravityPoseErrorId(owner.id), content: [], stopReason: "error", errorMessage: ANTIGRAVITY_POSE_UNSYNCHRONIZED });
	chatStore.saveMessages(id, blocked);
	assert.equal(mobileSession(current()).reasoning, "blocked");
	assert.equal(reasoningLibrary().status.resume, false);
	assert.equal(reasoningLibrary().status.fresh, 1);
	const retry = await startReasoning(reasoningLibrary().status.token, async () => new Response(null));
	assert.ok(retry.id && retry.id !== id);
	assert.equal(reasoningLibrary().first?.active, retry.id);
	assert.ok(admitPracticeProblem(createPracticeGate({ chatId: id, chatStore }), pose)?.isError);
	assert.equal(admitPracticeProblem(createPracticeGate({ chatId: retry.id, chatStore }), pose), undefined);
	chatStore.deleteChat(retry.id);
	// Older records may already contain a replacement. Replay those faithfully.
	const replacement = structuredClone(active.messages.slice(active.messages.findIndex(m => m.role === "assistant")));
	for (const message of replacement) {
		message.id += "_replacement";
		if (message.role === "assistant") for (const block of message.content) {
			if (block.type === "toolCall") block.id = "p2";
		}
		if (message.role === "toolResult") message.toolCallId = "p2";
	}
	assert.equal(reasoningAttempt(id, [...blocked, ...replacement, newProblemDismissedMarker("p2")])?.result?.outcome, "skipped");
	chatStore.saveMessages(id, active.messages);
	assert.equal(mobileSession(active).problem?.statement, pose.statement);
	assert.doesNotMatch(JSON.stringify(mobileSession(active)), /Private|n_a|arg_1/);
	assert.doesNotMatch(JSON.stringify(projectView(active.messages)), /Private principle/);
	assert.equal((await startReasoning(reasoningLibrary().status.token, run)).id, id);
	assert.equal(reasoningAttempt(id, [...active.messages, newProblemDismissedMarker("p")])?.result?.outcome, "skipped");
	const input = mobileInput(active, { action: "thinking", revision: revision(active), target: "p", text: "My solution" });
	assert.ok(input);
	const [handwritten] = inputAppends(active, input, { via: "ipad", noVision: false, attachments: [
		{ pageId: "pg_aaaaaaaa", pageNumber: 1, kind: "ink", version: 1, file: "pg_aaaaaaaa-v1.png", mimeType: "image/png" },
	] });
	assert.match(JSON.stringify(handwritten), /pg_aaaaaaaa-v1.png/);
	const hint = { ...fauxAssistantMessage([fauxText("Think about the outflow.")]), id: "hint" };
	assert.equal(reasoningAttempt(id, [...active.messages, handwritten!, hint, newProblemDismissedMarker("p")])?.result?.outcome, "assisted");
	assert.equal(reasoningAttempt(id, [...active.messages, handwritten!, { ...hint, stopReason: "aborted" }, newProblemDismissedMarker("p")])?.result?.outcome, "skipped");
	const skip = (revision: string) => mobilePost(new Request(api, { method: "POST", headers,
		body: JSON.stringify({ action: "skip-reasoning", id, target: "p", revision }) }));
	assert.equal((await skip("stale")).status, 409);
	await run(id, input);
	const completed = current();
	graphStore.rewriteLedgers({ chains: graphStore.readChains().slice(1) });
	assert.equal(mobileSession(completed).reasoning, "independent");
	const withFeedback = [...completed.messages];
	const submission = withFeedback.findIndex(m => m.role === "custom" && m.customType === "practice-thinking");
	assert.ok(submission >= 0);
	withFeedback.splice(submission + 1, 0, hint);
	assert.equal(reasoningAttempt(id, withFeedback)?.result?.outcome, "assisted");
	const ack = completed.messages.find(m => m.role === "toolResult" && m.toolName === "conclude");
	assert.ok(ack && ack.role === "toolResult");
	const rejected = { ...hint, content: [...hint.content, fauxToolCall("conclude", conclude, { id: "bad" })] };
	withFeedback.splice(submission + 1, 1, rejected, { ...ack, id: "error", toolCallId: "bad", isError: true });
	assert.equal(reasoningAttempt(id, withFeedback)?.result?.outcome, "assisted");
	assert.equal(mobileInput(completed, { action: "next", revision: revision(completed) }), undefined);
	assert.throws(() => inputAppends(completed, { type: "next" }), /next review/);
	assert.equal(reasoningLibrary().status.nextDue, reviewDay(Date.now(), 4));
	assert.equal(reasoningLibrary().status.token, undefined);
	const gate = createPracticeGate({ chatId: id, chatStore });
	assert.ok(admitPracticeProblem(gate, pose)?.isError);
	const open = { ...gate, reviewClosed: false };
	assert.ok(admitPracticeProblem(open, { ...pose, target: ["n_c"] })?.isError);
	assert.ok(admitPracticeProblem(open, { ...pose, mode: "recall" })?.isError);
	const acknowledgedSkip = structuredClone(completed.messages);
	for (const message of acknowledgedSkip) {
		if (message.role === "assistant") for (const block of message.content) {
			if (block.type === "toolCall" && block.name === "conclude") {
				block.arguments.outcome = "movedOn";
				message.content.push(fauxText("Okay, we will skip."));
			}
		}
	}
	assert.equal(reasoningAttempt(id, acknowledgedSkip)?.result?.outcome, "skipped");
	for (const message of completed.messages) {
		if (message.role === "assistant") for (const block of message.content) {
			if (block.type === "toolCall" && block.name === "conclude") {
				block.arguments.rung = "R1";
				block.arguments.outcome = "movedOn";
			}
		}
	}
	assert.equal(reasoningAttempt(id, completed.messages)?.result?.outcome, "assisted");
	// Restore the active fixture to test deferral, including replay from a stale device.
	chatStore.saveMessages(id, active.messages);
	assert.equal((await skip(revision(current()))).status, 200);
	assert.equal((await skip(revision(current()))).status, 409);
	assert.equal(mobileSession(current()).reasoning, "skipped");
	const dismissed = current();
	dismissed.messages.push(...concludedByDismissalPair("p"));
	assert.doesNotMatch(JSON.stringify(mobileSession(dismissed)), /Private solution/);
	assert.equal(reasoningLibrary().status.nextDue, reviewDay(Date.now(), 1));

	// A refused generation can be retried on a repaired model or deferred
	// without needing an answerable pose. A stale defer cannot skip the next item.
	graphStore.appendChain({ ...chain, id: "arg_new", premises: ["n_a"], createdAt: old,
		provenance: [{ chatId: lesson.id, messageId: "m" }] });
	const refuse = async () => new Response(null, { status: 503 });
	const count = chatStore.listChats().length;
	assert.equal((await startReasoning(reasoningLibrary().status.token, refuse)).status, 503);
	assert.equal(chatStore.listChats().length, count);
	assert.equal(reasoningLibrary().status.fresh, 1);
	await startReasoning(reasoningLibrary().status.token, async chatId => {
		const shell = chatStore.getChat(chatId)!;
		chatStore.saveMessages(chatId, [...shell.messages, newUserMessage("Start")]);
		return refuse();
	});
	const failed = reasoningLibrary();
	assert.equal(failed.status.canDefer, true);
	stores.settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "zai", id: "glm-5.3-flash" }, thinkingLevel: "low" } } });
	assert.equal((await startReasoning(failed.status.token, refuse)).status, 503);
	assert.equal(chatStore.getChat(failed.first!.active!)!.settings?.model?.provider, "zai");
	assert.equal((await startReasoning(failed.status.token, refuse, true)).id, failed.first!.active);
	assert.equal((await startReasoning(failed.status.token, refuse, true)).status, 409);
	assert.equal(reasoningLibrary().status.token, undefined);
	const read = t.mock.method(graphStore, "readChains", () => { throw new Error("test graph failure"); });
	t.mock.method(console, "error", () => {});
	assert.equal((await startReasoning("unavailable", refuse)).status, 500);
	read.mock.restore();
});
