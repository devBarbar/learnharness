import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type AssistantMessage, type Context, type ToolResultMessage } from "@earendil-works/pi-ai";
import { filingShelf, goalFolder, openFiling, settleFiling, type EarlierSession } from "../src/core/session-filing.ts";
import type { SourceOrganization } from "../src/core/source-organization.ts";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ChatInput } from "../src/core/input-events.ts";
import { activeProblemOccurrenceOf } from "../src/core/native-messages.ts";

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lh-filing-")));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "fixture";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { stores } = await import("../src/server/stores.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { sessionFiling } = await import("../src/server/session-filing.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { createPracticeAgent, createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { createProberTools } = await import("../src/agent/tools.ts");
const { querySavedSessions, grepSavedSessions } = await import("../src/server/session-query/evidence.ts");
const { POST: desktop } = await import("../app/api/chats/route.ts");
const { GET: chatRoute, PUT: renameRoute } = await import("../app/api/chats/[id]/route.ts");
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const token = "f".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
stores.settingsStore.writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" } } });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const phone = async (body: object) => (await mobilePost(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }))).json();
const start = async (body: object): Promise<string> => (await (await desktop(new Request(url, { method: "POST", body: JSON.stringify(body) }))).json()).id;
const chat = (id: string) => stores.chatStore.getChat(id)!;
const placed = (id: string) => stores.sourceOrganizationStore.read().placements[id];
const newFolder = (name: string, parentId: string | null = null) => sourceDirectory.change({ action: "create-folder", name, parentId }).createdFolderId!;

/** What the scripted model sees: its conversation, instructions and tools. */
type Turn = { messages: Context["messages"]; prompt: string; tools: AgentTool[] };
type Step = (seen: Turn) => AssistantMessage;
const call = (name: string, args: Record<string, unknown>, id = name) => fauxAssistantMessage([fauxToolCall(name, args as never, { id })], { stopReason: "toolUse" });
const ask: Step = () => call("ask_user_question", { question: "What for?", options: [{ label: "An exam" }, { label: "Curiosity" }] }, "q" + crypto.randomUUID());
const filingTool = (seen: Turn) => seen.tools.find(t => t.name === "file_session");
const offered = (seen: Turn) => Object.keys((filingTool(seen)!.parameters as unknown as { properties: object }).properties);
const lastResult = (seen: Turn) => seen.messages.findLast((m): m is ToolResultMessage => m.role === "toolResult")!;
const resultText = (seen: Turn) => lastResult(seen).content.map(c => c.type === "text" ? c.text : "").join("");
const problem = { statement: "Two pages, one frame. What happens?", mode: "recall", modelSolution: "A fault each time." };

/** One real turn through the chat handler, with a scripted model. */
async function turn(id: string, input: string | ChatInput, ...steps: Step[]) {
	const faux = createFauxCore({});
	const failures: unknown[] = [];
	let agent: ReturnType<typeof createPracticeAgent> | undefined;
	faux.setResponses(steps.map(step => ({ messages }: { messages: Context["messages"] }) => {
		// A failed expectation inside a step would only end the turn.
		try { return step({ messages, prompt: agent!.state.systemPrompt, tools: agent!.state.tools }); }
		catch (error) { failures.push(error); throw error; }
	}));
	const practice = chat(id).kind === "practice";
	const response = await handleChatInput(id, typeof input === "string" ? { type: "text", text: input } : input, (opts: AgentBuildOptions) => {
		const options = { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } };
		return agent = practice ? createPracticeAgent({ chatId: id, chatStore: stores.chatStore }, options)
			: createProberAgent({ chatId: id, chatStore: stores.chatStore, jobStore: stores.jobStore, spawn: () => {}, deliver: () => {} }, options);
	});
	if (!response.ok) assert.fail(await response.text());
	const live = runningTurn(id);
	if (live) await new Response(live.subscribe()).text();
	if (failures.length) throw failures[0];
	assert.equal(faux.state.callCount, steps.length);
}

/** A session from before: whatever it is called and wherever it sits, it stays. */
function older(title: string) {
	const { id } = stores.chatStore.createChat(title);
	stores.chatStore.saveMessages(id, [{ id: "u" + id, role: "user", content: title, timestamp: 1 }]);
	return id;
}

const systems = newFolder("Operating systems");
const notes = path.join(root, "Paging.md");
fs.writeFileSync(notes, "A page table maps pages to frames.");
const state = stores.sourceOrganizationStore.read();
state.folders[0]!.defaultSources = [{ path: notes, directory: false }];
stores.sourceOrganizationStore.write(state);

test("the first step names a new session and files it with the folder's files", async () => {
	const before = older("An older session");
	const id = await start({ title: "Explain paging again, I don't get it" });
	assert.equal(chat(id).title, "Explain paging again, I don't get it");
	assert.deepEqual(chat(id).unsettled, ["name", "folder"]);
	assert.ok(stores.chatStore.listChats().every(c => !("unsettled" in c)));
	const { updatedAt } = chat(id);
	await turn(id, "Explain paging again, I don't get it",
		seen => {
			assert.deepEqual(offered(seen), ["title", "folderId", "newFolder"]);
			assert.match(seen.prompt, /## File this session/);
			assert.ok(seen.prompt.includes(JSON.stringify({ id: systems, name: "Operating systems", sessions: [], covers: [] })));
			assert.ok(!seen.prompt.includes("An older session"), "an older session can't move, so it isn't offered");
			return call("file_session", { title: "Operating systems: paging", folderId: systems });
		},
		seen => {
			assert.match(resultText(seen), /Leave \\"Operating systems\\" out of the title/);
			return call("file_session", { title: "Paging from scratch", folderId: "gone" }, "second");
		},
		seen => {
			assert.match(resultText(seen), /No folder has the id/);
			assert.equal(chat(id).title, "Explain paging again, I don't get it", "a refused choice changes nothing");
			return call("file_session", { title: " “Paging from scratch.” ", folderId: systems, newFolder: null }, "third");
		},
		seen => {
			assert.match(resultText(seen), /now called "Paging from scratch" and sits in the folder "Operating systems"/);
			assert.ok(resultText(seen).includes(notes));
			assert.deepEqual(lastResult(seen).details, { ok: true, title: "Paging from scratch", folder: "Operating systems", created: false, files: 1 });
			return call("file_session", { title: "Another name" }, "fourth");
		},
		seen => {
			assert.match(resultText(seen), /already has its name and place/);
			return ask(seen);
		});
	const filed = chat(id);
	assert.equal(filed.title, "Paging from scratch");
	assert.deepEqual(placed(id), { folderId: systems });
	assert.deepEqual(filed.lessonSources, [{ path: notes, directory: false }]);
	assert.deepEqual(filed.unsettled, []);
	assert.ok(filed.updatedAt >= updatedAt);
	assert.equal(sessionFiling(id), undefined);
	assert.equal(chat(before).title, "An older session");
	assert.equal(placed(before), undefined);
	const header = await (await chatRoute(new Request(url + "?view=organization"), { params: Promise.resolve({ id }) })).json();
	assert.deepEqual([header.title, header.folderId, header.lessonSources], ["Paging from scratch", systems, filed.lessonSources]);
	const device = await (await mobileGet(new Request(url + "?id=" + id, { headers }))).json();
	assert.deepEqual([device.title, device.folder.name, device.lessonSources], ["Paging from scratch", "Operating systems", filed.lessonSources]);
	assert.doesNotMatch(JSON.stringify(device.items), /file_session|Paging from scratch/);
});

test("an opening that leaves the subject open keeps its title until the answer settles it", async () => {
	const id = await start({ title: "Exam" });
	await turn(id, "Exam", ask);
	assert.equal(chat(id).title, "Exam");
	assert.deepEqual(chat(id).unsettled, ["name", "folder"]);
	const pending = sessionFiling(id)!;
	assert.equal(pending.pending(), true);
	const deliver: unknown[] = [];
	const assessment = { strands: [{ strand: "Scheduling", assessment: "Knows round robin." }], summary: "Start with fairness." };
	const tools = createProberTools({ chatId: id, chatStore: { ...stores.chatStore, getChat: () => ({ ...chat(id), messages: [] }) },
		jobStore: stores.jobStore, spawn: () => {}, deliver: s => deliver.push(s), filing: pending });
	const refused = await tools.probe_done!.execute!("early", { assessment });
	assert.match((refused.details as { error: string }).error, /file_session/);
	assert.equal(deliver.length, 0);
	const filed = await tools.file_session!.execute!("now", { title: "Scheduling for the exam", folderId: systems });
	assert.equal((filed.details as { ok: boolean }).ok, true);
	assert.equal((await tools.probe_done!.execute!("late", { assessment })).details.ok, true);
	assert.equal(deliver.length, 1);
});

test("a second session on a subject opens a folder for both", async () => {
	const first = await start({ title: "Teach me about habits please" });
	await turn(first, "Teach me about habits please", () => call("file_session", { title: "Habits" }), ask);
	assert.equal(chat(first).title, "Habits");
	assert.equal(placed(first), undefined, "one session alone gets no folder");
	const { messages, updatedAt } = chat(first);
	const untouched = older("Habits, long ago");
	const second = await start({ title: "why do I keep breaking routines" });
	await turn(second, "why do I keep breaking routines",
		seen => {
			assert.ok(seen.prompt.includes(JSON.stringify({ id: first, name: "Habits", covers: [] })));
			return call("file_session", { title: "Keeping routines", newFolder: { name: "Habits and routines", sessions: [first, untouched] } });
		},
		seen => {
			assert.match(resultText(seen), /Only sessions listed outside/);
			return call("file_session", { title: "Keeping routines", newFolder: { name: "Habits and routines", sessions: [] } }, "alone");
		},
		seen => {
			assert.match(resultText(seen), /needs an earlier session/);
			return call("file_session", { title: "Keeping routines", newFolder: { name: "operating  systems", sessions: [first] } }, "taken");
		},
		seen => {
			assert.match(resultText(seen), new RegExp(systems));
			return call("file_session", { title: "Keeping routines", newFolder: { name: "Habits and routines", sessions: [first] } }, "both");
		}, ask);
	const folder = stores.sourceOrganizationStore.read().folders.find(f => f.name === "Habits and routines")!;
	assert.equal(folder.parentId, null);
	assert.deepEqual([placed(first), placed(second), placed(untouched)], [{ folderId: folder.id }, { folderId: folder.id }, undefined]);
	assert.deepEqual([chat(first).title, chat(first).messages, chat(first).updatedAt], ["Habits", messages, updatedAt]);
	const third = await start({ title: "Habits again" });
	const { shelf } = sessionFiling(third)!;
	assert.deepEqual(shelf.folders!.find(f => f.id === folder.id)!.sessions.toSorted(), ["Habits", "Keeping routines"]);
	assert.deepEqual(shelf.outside, []);
});

test("a name or folder set by the learner stays, before and during the first step", async () => {
	const chosen = await start({ title: "Threads vs processes?", folderId: systems });
	assert.deepEqual(chat(chosen).unsettled, ["name"]);
	await turn(chosen, "Threads vs processes?",
		seen => {
			assert.deepEqual(offered(seen), ["title"]);
			assert.match(seen.prompt, /It sits in the folder "Operating systems"/);
			return call("file_session", { title: "Paging from scratch" });
		},
		seen => {
			assert.match(resultText(seen), /already called/);
			return call("file_session", { title: "Threads and processes" }, "own");
		}, ask);
	assert.deepEqual([chat(chosen).title, placed(chosen)], ["Threads and processes", { folderId: systems }]);

	const renamed = await start({ title: "Something about locks" });
	await renameRoute(new Request(url, { method: "PUT", body: JSON.stringify({ title: "My locks" }) }), { params: Promise.resolve({ id: renamed }) });
	assert.deepEqual(chat(renamed).unsettled, ["folder"]);
	await turn(renamed, "Something about locks",
		seen => {
			assert.deepEqual(offered(seen), ["folderId", "newFolder"]);
			return call("file_session", { folderId: systems });
		}, ask);
	assert.deepEqual([chat(renamed).title, placed(renamed)], ["My locks", { folderId: systems }]);

	const other = newFolder("Mine");
	const moved = await start({ title: "Deadlocks" });
	await turn(moved, "Deadlocks", () => {
		// Both changes arrive from another device while the tutor is thinking.
		sourceDirectory.change({ action: "move", kind: "source", id: moved, parentId: other });
		stores.chatStore.renameChat(moved, "Deadlocks, my way");
		return call("file_session", { title: "Deadlock basics", folderId: systems });
	}, ask);
	assert.deepEqual([chat(moved).title, placed(moved)], ["Deadlocks, my way", { folderId: other }]);
	assert.equal(chat(moved).lessonSources, undefined);

	const atRoot = await start({ title: "Semaphores" });
	sourceDirectory.change({ action: "move", kind: "source", id: atRoot, parentId: null });
	assert.deepEqual(sessionFiling(atRoot)?.open, { name: true, folder: false });
});

test("practice is filed before its first problem and never during one", async () => {
	const id = await start({ title: "quiz me on page replacement", kind: "practice" });
	await turn(id, "quiz me on page replacement",
		seen => {
			assert.match(seen.prompt, /before the first problem/);
			assert.match(seen.prompt, /Never give away a method or result/);
			return call("problem", problem);
		});
	assert.equal(chat(id).title, "quiz me on page replacement");
	const occurrence = activeProblemOccurrenceOf(chat(id).messages)!;
	await turn(id, { type: "thinking", problemCallId: occurrence.toolCallId, text: "Stuck", occurrence }, seen => {
		assert.equal(filingTool(seen), undefined);
		assert.doesNotMatch(seen.prompt, /## File this session/);
		return fauxAssistantMessage([fauxText("Look at the second frame.")]);
	});

	// The phone asks for a practice title, so a typed one is the learner's own.
	const typed = await phone({ action: "create", kind: "practice", title: "My drill" });
	assert.deepEqual(chat(typed.id).unsettled, ["folder"]);
	const suggested = await phone({ action: "create", kind: "practice", title: "Mixed practice", named: false });
	assert.deepEqual(chat(suggested.id).unsettled, ["name", "folder"]);
	const lesson = await phone({ action: "create", kind: "teach", title: "How do locks work" });
	assert.deepEqual(chat(lesson.id).unsettled, ["name", "folder"]);
});

test("whole tasks keep their names and follow their goal or its subject", async () => {
	const goals = (request: object) => phone({ action: "goals", request });
	const definition = { criteria: "Correct steps", conditions: "No notes", days: 7 };
	const { revision } = await (await mobileGet(new Request(url + "?view=goals", { headers }))).json();
	const exam = await goals({ op: "create", revision, task: "Solve an Operating Systems exam", ...definition });
	const attempt = await goals({ op: "start", revision: exam.revision, id: exam.selected, kind: "attempt", strategy: "", focus: "" });
	assert.equal(chat(attempt.chatId).title, "Whole task · Solve an Operating Systems exam");
	assert.deepEqual(placed(attempt.chatId), { folderId: systems }, "the task names the folder");
	assert.equal(chat(attempt.chatId).lessonSources, undefined);
	assert.equal(sessionFiling(attempt.chatId), undefined, "a tutor's word before the attempt would count as help");
	const talk = await goals({ op: "create", revision: attempt.revision, task: "Hold a short speech", ...definition });
	const coach = await goals({ op: "start", revision: talk.revision, id: talk.selected, kind: "coach", strategy: "", focus: "" });
	assert.deepEqual(sessionFiling(coach.chatId)?.open, { name: false, folder: true });
	const speaking = newFolder("Speaking");
	assert.equal((await sessionFiling(coach.chatId)!.file({ folderId: speaking })).ok, true);
	const drill = await goals({ op: "start", revision: coach.revision, id: talk.selected, kind: "drill", strategy: "", focus: "Opening line" });
	assert.deepEqual(placed(drill.chatId), { folderId: speaking }, "later sessions follow the goal's last one");
	sourceDirectory.change({ action: "move", kind: "source", id: drill.chatId, parentId: null });
	const next = await goals({ op: "start", revision: drill.revision, id: talk.selected, kind: "drill", strategy: "", focus: "Closing line" });
	assert.equal(placed(next.chatId), undefined, "moved out by the learner, so the next one stays out too");
});

test("trouble with the library never holds up a lesson", async () => {
	const id = await start({ title: "Interrupts, quickly" });
	const filing = sessionFiling(id)!;
	const { write } = stores.sourceOrganizationStore;
	stores.sourceOrganizationStore.write = () => { throw new Error("disk full"); };
	try {
		const result = await filing.file({ title: "Interrupts", folderId: systems });
		assert.deepEqual(result, { ok: false, error: "Saving failed. Carry on without filing." });
	} finally { stores.sourceOrganizationStore.write = write; }
	assert.equal(filing.pending(), false, "the probe can still end");
	assert.equal(chat(id).title, "Interrupts, quickly");
	assert.deepEqual(sessionFiling(id)?.open, { name: true, folder: true }, "the next turn tries again");
	const { read } = stores.sourceOrganizationStore;
	stores.sourceOrganizationStore.read = () => { throw new Error("damaged"); };
	try {
		assert.deepEqual(sessionFiling(id)?.open, { name: true, folder: false });
		assert.equal((await sessionFiling(id)!.file({ title: "Interrupts" })).ok, true);
	} finally { stores.sourceOrganizationStore.read = read; }
	assert.equal(chat(id).title, "Interrupts");
	fs.unlinkSync(notes);
	const late = await start({ title: "Traps" });
	assert.equal((await sessionFiling(late)!.file({ title: "Traps and faults", folderId: systems })).ok, true);
	assert.equal(chat(late).lessonSources, undefined, "a missing file is left out");
});

test("the tutor's look-ups say which folder a session is in", async () => {
	const inner = newFolder("Memory", systems);
	const id = await start({ title: "TLB", folderId: inner });
	stores.chatStore.saveMessages(id, [{ id: "m1", role: "user", content: "Why is a translation lookaside buffer fast?", timestamp: 1 }]);
	const { rows } = await querySavedSessions(`SELECT title,folder,kind FROM sessions WHERE session_id='${id}'`);
	assert.deepEqual(rows, [["TLB", "Operating systems › Memory", "teach"]]);
	const { hits } = await grepSavedSessions({ pattern: "lookaside" });
	assert.deepEqual(hits.map(h => [h.title, h.folder]), [["TLB", "Operating systems › Memory"]]);
	const loose = older("Loose talk about swapping");
	const outside = await grepSavedSessions({ pattern: "swapping", session_id: loose });
	assert.equal("folder" in outside.hits[0]!, false);
	const { proberGraphTools } = await import("../src/agent/tools/graph.ts");
	const node = { id: "n1", name: "TLB hit", statement: "Private statement", aliases: [], createdAt: "2026-01-01T00:00:00.000Z", provenance: [{ chatId: id, messageId: "m1" }] };
	const graph = { ...stores.graphStore, readNodes: () => [node], readChains: () => [], readSources: () => [] };
	const { sessionFolders } = await import("../src/server/source-organization.ts");
	const list = await proberGraphTools({ chatStore: stores.chatStore, graphStore: graph, folders: sessionFolders }).list_sessions!.execute!("l", {});
	assert.match(list.details, /TLB \(chat, folder "Operating systems › Memory", 1 proposition, born/);
});

test("filing rules: shelf limits, own placements and fixed homes", () => {
	const organization: SourceOrganization = { version: 1, folders: [
		{ id: "a", name: "Analysis", parentId: null, createdAt: "2026-01-01T00:00:00.000Z" },
		{ id: "b", name: "Real analysis", parentId: "a", createdAt: "2026-01-01T00:00:00.000Z" },
	], placements: { in: { folderId: "a" }, root: { folderId: null } } };
	const session = (id: string, extra: Partial<EarlierSession> = {}): EarlierSession => ({ id, title: id, topics: ["T1", "T2"], movable: true, ...extra });
	const open = { name: true, folder: true };
	assert.deepEqual(openFiling({ id: "x", unsettled: ["name", "folder"] }, organization), open);
	assert.deepEqual(openFiling({ id: "root", unsettled: ["name", "folder"] }, organization), { name: true, folder: false });
	assert.equal(openFiling({ id: "x", unsettled: [] }, organization), undefined);
	assert.equal(openFiling({ id: "x" }, organization), undefined);
	const many = [session("in"), session("root"), session("old", { movable: false }), ...Array.from({ length: 60 }, (_, i) => session("s" + i))];
	const shelf = filingShelf("x", open, many, organization);
	assert.deepEqual(shelf.folders!.map(f => [f.name, f.sessions, f.covers]), [["Analysis", ["in"], ["T1", "T2"]], ["Analysis › Real analysis", [], []]]);
	assert.equal(shelf.outside!.length, 40);
	assert.ok(shelf.outside!.every(s => s.id.startsWith("s")));
	const fresh = { id: "new", createdAt: "2026-01-02T00:00:00.000Z" };
	const settle = (choice: Parameters<typeof settleFiling>[0]) => settleFiling(choice, open, "x", many, organization, fresh);
	const problems = (choice: Parameters<typeof settleFiling>[0]) => { const r = settle(choice); assert.ok("problems" in r); return r.problems.join(" "); };
	assert.match(problems({ title: " … " }), /Give the session a title/);
	assert.match(problems({ title: "x".repeat(49) }), /within 48/);
	assert.match(problems({ title: "S5" }), /already called "s5"/);
	assert.match(problems({ title: "Limits", folderId: "a", newFolder: { name: "Limits", sessions: ["s1"] } }), /either/);
	assert.match(problems({ title: "Limits", newFolder: { name: "Limits", sessions: ["s1"] } }), /Leave "Limits" out/);
	assert.ok(!("problems" in settle({ title: "Functional analysis", folderId: "b" })), "only the whole folder name counts");
	const outside = settle({ title: "Exam on 14.12." });
	assert.ok(!("problems" in outside));
	assert.deepEqual(outside, { title: "Exam on 14.12.", created: false }, "a date keeps its full stop");
	assert.equal(goalFolder(organization, "Prove a theorem in real analysis", []), "b", "the longest name wins");
	assert.equal(goalFolder(organization, "Functionalanalysis", []), undefined);
	assert.equal(goalFolder(organization, "Real analysis", ["in"]), "a");
	assert.equal(goalFolder(organization, "Real analysis", ["in", "root"]), undefined);
});
