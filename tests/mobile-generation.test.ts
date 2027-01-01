import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate } from "../plugins/flashcards/src/backend.cjs";

const root = mkdtempSync(join(tmpdir(), "lh-mobile-generation-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = join(root, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => rmSync(root, { recursive: true, force: true }));
const { mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { createPluginDocumentConverter } = await import("../src/server/plugin-documents.ts");
const { graphSnapshot } = await import("../src/core/graph.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const token = "n".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const post = (body: object, auth = true) => mobilePost(new Request("http://localhost/api/mobile", {
	method: "POST", headers: auth ? headers : {}, body: body instanceof FormData ? body : JSON.stringify(body),
}));
function file(name: string, text: string) {
	const form = new FormData();
	form.append("file", new File([text], name));
	return form;
}

async function flashcards(t: TestContext) {
	const host = await getPluginHost();
	const handlers = new Map<string, (input: unknown) => unknown>();
	const converter = createPluginDocumentConverter({ convertPdf: async () => ({ kind: "converted",
		pages: [{ kind: "text", number: 1, markdown: "Private PDF contents" }, { kind: "image-only", number: 2 }] }) });
	const model = { provider: "test", id: "private" };
	const tasks: { id: string; input: unknown; status: string; result?: unknown; resolve?: () => void }[] = [];
	const task = (id: string) => tasks.find(item => item.id === id)!;
	activate({
		dataDirectory: mkdtempSync(join(root, "cards-")), signal: t.signal,
		learning: { graph: () => graphSnapshot(stores) },
		inference: { catalog: async () => ({ slots: { cheap: { model } }, models: [{ ...model, name: "private" }] }) },
		handle: (name: string, fn: (input: unknown) => unknown) => handlers.set(name, fn),
		cleanup: (fn: () => void) => t.after(fn), events: { emit() {} },
		workers: {
			register: () => () => {}, subscribe: () => () => {}, list: () => tasks, get: task,
			start(_worker: string, { input }: { input: unknown }) {
				const value = { id: String(tasks.length), input, status: "running" };
				tasks.push(value);
				return value;
			},
			wait: (id: string) => new Promise<void>(resolve => { task(id).resolve = resolve; }),
			cancel(id: string) { task(id).status = "cancelled"; task(id).resolve!(); },
		},
	});
	t.mock.method(host, "call", async (plugin: string, operation: string, input: unknown) => {
		assert.equal(plugin, "flashcards");
		return handlers.get(operation)!(input);
	});
	t.mock.method(host, "convertDocument", (plugin: string, request: Request) => {
		assert.equal(plugin, "flashcards");
		return converter.convert(request, request.signal);
	});
	return tasks;
}

test("only a paired learner can ask for a lesson and only the review ticket reaches Flashcards", async t => {
	const host = await getPluginHost();
	const calls: unknown[] = [];
	t.mock.method(host, "call", async (...args: unknown[]) => {
		calls.push(args);
		return { id: "chat_review" };
	});
	const ticketId = crypto.randomUUID();
	const request = { action: "explain-review", ticketId, rating: 4, lessonId: "other", question: "ignored", answer: "ignored" };
	assert.equal((await post(request, false)).status, 403);
	assert.equal((await post({ ...request, ticketId: "" })).status, 400);
	assert.deepEqual(await (await post(request)).json(), { id: "chat_review" });
	assert.deepEqual(calls, [["flashcards", "explain-review", { ticketId }]]);
});

test("paired selection previews before generation, retries once and shows the saved card", async t => {
	const tasks = await flashcards(t);
	const node = { id: "n_light", name: "Light", statement: "Light travels in a vacuum." };
	const lesson = stores.chatStore.createChat("Waves");
	stores.graphStore.appendNode({ ...node, createdAt: new Date().toISOString(), aliases: ["private"],
		provenance: [{ chatId: lesson.id, messageId: "private" }] });
	assert.equal((await post({ action: "card-sources" }, false)).status, 403);
	assert.deepEqual(await (await post({ action: "card-sources" })).json(), {
		nodes: [node], sessions: [{ id: lesson.id, title: "Waves", conceptIds: [node.id] }],
	});
	const preview = (propositionIds: unknown) => post({ action: "preflight-cards", propositionIds });
	for (const ids of [[], [3], [node.id, node.id]]) assert.equal((await preview(ids)).status, 400);
	assert.equal((await preview(["missing"])).status, 409);
	const plan = await (await preview([node.id])).json();
	assert.equal(plan.propositionCount, 1);
	assert.ok(plan.estimatedTokens > 0);
	assert.doesNotMatch(JSON.stringify(plan), /private/);
	const start = { action: "start-generation", preflightId: plan.id, requestId: plan.id };
	assert.equal((await post(start, false)).status, 403);
	assert.equal((await post({ ...start, preflightId: "expired" })).status, 409);
	assert.equal(tasks.length, 0);
	const running = await (await post(start)).json();
	assert.equal(running.batch.status, "running");
	assert.doesNotMatch(JSON.stringify(running), /chunks|requestId|preflightId|settings|private/);
	assert.equal((await post(start)).status, 200);
	assert.equal(tasks.length, 1);
	const card = { question: "Can light travel through a vacuum?", answer: "Yes." };
	const task = tasks[0]!;
	task.status = "succeeded";
	task.result = { propositions: [{ propositionId: node.id, cards: [card] }] };
	task.resolve!();
	const saved = await (await post({ action: "card-library" })).json();
	assert.equal(saved.batch.status, "completed");
	assert.equal(saved.batch.added, 1);
	assert.equal(saved.decks[0].name, "Waves");
	assert.equal(saved.decks[0].cards[0].question, card.question);
});

test("session picks include shared premises once per session and omit practice and empty sessions", async t => {
	const tasks = await flashcards(t);
	const first = stores.chatStore.createChat("Motion");
	const second = stores.chatStore.createChat("Motion");
	const practice = stores.chatStore.createChat("private drill", "practice");
	stores.chatStore.createChat("Empty");
	const createdAt = new Date().toISOString();
	const add = (id: string, chatId: string, premises: string[] = []) => {
		const provenance = [{ chatId, messageId: "private" }];
		stores.graphStore.appendNode({ id, name: id, statement: id, aliases: [], createdAt, provenance });
		if (premises.length) stores.graphStore.appendChain({ id: "arg_" + id, premises, conclusion: id, createdAt, provenance });
	};
	add("speed", first.id);
	add("velocity", first.id, ["speed"]);
	add("distance", second.id, ["speed"]);
	add("time", second.id, ["speed", "distance"]);
	add("drill", practice.id, ["speed"]);
	const outer = sourceDirectory.change({ action: "create-folder", name: "Science", parentId: null }).createdFolderId!;
	const parentId = sourceDirectory.change({ action: "create-folder", name: "Physics", parentId: outer }).createdFolderId!;
	sourceDirectory.change({ action: "move", kind: "source", id: second.id, parentId });
	const result = await (await post({ action: "card-sources" })).json();
	const folder = (id: string) => result.sessions.find((s: { id: string }) => s.id === id).folder;
	assert.deepEqual([folder(first.id), folder(second.id)], [undefined, "Science › Physics"], "the folder tells sessions of one name apart");
	const members = (id: string) => result.sessions.find((s: { id: string }) => s.id === id).conceptIds;
	assert.deepEqual(members(first.id).sort(), ["speed", "velocity"]);
	assert.deepEqual(members(second.id).sort(), ["distance", "speed", "time"]);
	assert.equal(result.sessions.filter((s: { title: string }) => s.title === "Motion").length, 2);
	assert.doesNotMatch(JSON.stringify(result), /private|Empty/);
	const propositionIds = [...new Set([...members(first.id), ...members(second.id)])];
	const plan = await (await post({ action: "preflight-cards", propositionIds })).json();
	assert.equal(plan.propositionCount, 4);
	assert.equal(tasks.length, 0);
});

test("file uploads enforce pairing, preserve PDF notices and retry only unfinished work", async t => {
	const tasks = await flashcards(t);
	const pdf = () => file("Lecture.pdf", "%PDF-");
	assert.equal((await post(pdf(), false)).status, 403);
	assert.equal((await post(file("blank.txt", " "))).status, 400);
	const text = await (await post(file("Lesson.md", "Private notes"))).json();
	assert.equal(text.name, "Lesson.md");
	assert.doesNotMatch(JSON.stringify(text), /Private notes/);
	const plan = await (await post(pdf())).json();
	assert.equal(plan.name, "Lecture.pdf");
	assert.match(plan.notices.join(" "), /Skipped 1 image-only page/);
	assert.doesNotMatch(JSON.stringify(plan), /Private PDF contents|modelLabel/);
	assert.equal(tasks.length, 0);
	const start = (id: string) => post({ action: "start-generation", preflightId: id, requestId: id });
	const { batch } = await (await start(plan.id)).json();
	assert.equal(batch.kind, "file");
	assert.equal(tasks.length, 1);
	assert.deepEqual(await (await post(pdf())).json(), { existing: true, name: plan.name, deckId: batch.deckId });
	assert.equal((await post({ action: "cancel-generation", batchId: batch.id })).status, 200);
	assert.equal((await (await post({ action: "card-library" })).json()).batch.status, "cancelled");
	const retry = await (await post({ action: "retry-card-file", batchId: batch.id })).json();
	assert.equal(retry.name, plan.name);
	assert.equal(tasks.length, 1);
	assert.equal((await start(retry.id)).status, 200);
	assert.equal(tasks.length, 2);
	const task = tasks[1]!;
	task.status = "succeeded";
	task.result = { facts: [{ name: "Ice", statement: "Ice is frozen water.", cards: [{ question: "What is ice?", answer: "Frozen water." }] }] };
	task.resolve!();
	const saved = await (await post({ action: "card-library" })).json();
	assert.equal(saved.decks.length, 1);
	assert.equal(saved.decks[0].cards[0].answer, "Frozen water.");
});
