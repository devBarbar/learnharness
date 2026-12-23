import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { speechKey } from "../src/core/speech.ts";
import type { SessionGrepResult, SessionQueryResult } from "../src/core/session-evidence.ts";
import { createQuerySessionsTool } from "../src/agent/tools/query-sessions.ts";
import { assistedPractice, cuedCheck, legacyRecall, newSession } from "./helpers/session-query-fixtures.ts";

const data = await mkdtemp(path.join(tmpdir(), "lh-session-query-tool-"));
process.env.LH_DATA_DIR = data;
process.env.OPENROUTER_API_KEY = "fixture-presence-only";
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { createProberAgent, createTeacherAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
const { composeSideChatInstructions } = await import("../src/agent/side-chat.ts");
const { runResearcherAgent } = await import("../src/agent/subagents/researcher.ts");
const { querySavedSessions, grepSavedSessions, savedSessionMemory } = await import("../src/server/session-query/evidence.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { mobileInput, mobileSession } = await import("../src/server/companion/mobile-session.ts");
test.after(() => rm(data, { recursive: true, force: true }));
const chats = path.join(data, "chats");
await mkdir(chats);
const fixtures = [legacyRecall, cuedCheck, assistedPractice, newSession];
for (const record of fixtures) await writeFile(path.join(chats, `${record.id}.json`), JSON.stringify(record));
await writeFile(path.join(chats, "bad.json"), "not a session");

const proberContext = { chatId: newSession.id, chatStore, jobStore, deliver: () => {}, spawn: () => {} };
const model = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };

const chronology = `SELECT a.session_id, a.at_ms, q.message_index AS posed_at, a.message_index AS answered_at,
	a.correct, a.confidence, a.thinking,
	(SELECT count(*) FROM events p WHERE p.session_id=q.session_id AND p.kind='tutor_text'
		AND p.message_index<q.message_index AND p.text LIKE '%2 × 3%') AS prior_cues,
	(SELECT count(*) FROM side_messages t WHERE t.session_id=a.session_id AND t.role='assistant' AND t.at_ms < a.at_ms) AS prior_side_replies
	FROM events a JOIN events q ON q.session_id=a.session_id AND q.message_index=a.pose_message_index AND q.part_index=a.pose_part_index
	WHERE a.kind='answer' AND q.text LIKE '%chain rule%' ORDER BY a.at_ms`;

test("a fresh prober can retrieve both attempts, distinguish prior cues and pose a targeted follow-up offline", async () => {
	writeSettings({ graph: { enabled: false } });
	chatStore.saveSettings(newSession.id, { model });
	const faux = createFauxCore({});
	const readResult = <Result,>(message: { content?: unknown } | undefined): Result => {
		assert.ok(message && Array.isArray(message.content));
		return JSON.parse(message.content[0].text);
	};
	const targeted = "Without using the earlier numbers, what units cancel when two changing quantities are composed?";
	const [example] = createQuerySessionsTool(querySavedSessions).description.match(/SELECT s\.title[^`]+/) ?? [];
	assert.ok(example, "run the tool's documented attempt query verbatim");
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("query_sessions", { sql: example }, { id: "attempts" })], { stopReason: "toolUse" }),
		(context) => {
			const result = readResult<SessionQueryResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "attempts"));
			assert.deepEqual(result.rows.map(row => row[1]), [cuedCheck.id, legacyRecall.id]);
			assert.match(String(result.rows[0]?.[2]), /chain rule/);
			assert.match(String(result.rows[0]?.[5]), /units convert in sequence/);
			assert.match(String(result.rows[1]?.[6]), /Adding seems more natural/);
			assert.deepEqual(result.coverage, { sessions: 4, skipped: 1, complete: false });
			return fauxAssistantMessage([fauxToolCall("query_sessions", { sql: chronology }, { id: "context" })], { stopReason: "toolUse" });
		},
		(context) => {
			const result = readResult<SessionQueryResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "context"));
			const [uncued, cued] = result.rows;
			assert.ok(uncued && cued);
			assert.equal(uncued[0], legacyRecall.id);
			assert.equal(cued[0], cuedCheck.id);
			assert.ok(Number(uncued[1]) < Number(cued[1]));
			assert.deepEqual(uncued.slice(7), [0, 0]);
			assert.deepEqual(cued.slice(4, 6), [1, 90]);
			assert.deepEqual(cued.slice(7), [1, 1]);
			assert.ok(Number(cued[7]) > 0);
			return fauxAssistantMessage([fauxToolCall("grep_sessions", { pattern: "seconds cancel", session_id: cuedCheck.id }, { id: "wording" })], { stopReason: "toolUse" });
		},
		(context) => {
			const result = readResult<SessionGrepResult>(context.messages.find(m => m.role === "toolResult" && m.toolCallId === "wording"));
			assert.deepEqual(result.hits.map(hit => [hit.table, hit.session_id, hit.message_index, hit.field]), [["events", cuedCheck.id, 4, "thinking"]]);
			assert.match(result.hits[0]!.snippet, /meters per second/);
			return fauxAssistantMessage([fauxToolCall("ask_user_question", { question: targeted }, { id: "targeted" })], { stopReason: "toolUse" });
		},
	]);
	const newInput = "Can we start with a concrete rate?";
	const response = await handleChatInput(newSession.id, { type: "text", text: newInput }, opts => createProberAgent(proberContext, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	if (!response.ok) assert.fail(await response.text());
	const turn = runningTurn(newSession.id);
	const wire = turn ? await new Response(turn.subscribe()).text() : "";
	const saved = chatStore.getChat(newSession.id)!.messages;
	assert.equal(saved.filter(m => m.role === "toolResult" && m.toolName === "query_sessions" && !m.isError).length, 2, wire);
	assert.equal(saved.filter(m => m.role === "toolResult" && m.toolName === "grep_sessions" && !m.isError).length, 1, wire);
	assert.ok(saved.some(m => m.role === "assistant" && m.content.some(block => block.type === "toolCall" && block.arguments.question === targeted)));
	const newEvidence = await querySavedSessions(`SELECT kind,text FROM events WHERE session_id='${newSession.id}' ORDER BY message_index,part_index`);
	assert.deepEqual(newEvidence.rows, [["learner_text", newSession.messages[0]?.content], ["learner_text", newInput], ["question", targeted]], "search/query inputs and results never become new evidence");
	assert.deepEqual((await grepSavedSessions({ pattern: "seconds cancel", session_id: newSession.id })).hits, []);
});

const currentEvidence = /## Coverage and current understanding/;
const savedEvidence = /## Evidence from saved sessions|query_sessions|grep_sessions/;
const memoryTools = ["query_sessions", "grep_sessions"];

test("all main agents keep current-evidence doctrine and gate both memory tools and their guidance through one switch", () => {
	const faux = createFauxCore({});
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	for (const enabled of [undefined, true, false]) {
		const reservations: (readonly string[])[] = [];
		const options = {
			engine, chatId: newSession.id, sessionMemory: savedSessionMemory, toolToggles: { query_sessions: enabled },
			pluginContributions: (_context: unknown, names: readonly string[]) => { reservations.push(names); return { instructions: [], tools: [] }; },
		};
		const agents = [createProberAgent(proberContext, options), createTeacherAgent(undefined, options),
			createPracticeAgent({ chatId: assistedPractice.id, chatStore }, { ...options, chatId: assistedPractice.id })];
		assert.match(agents[0]!.state.systemPrompt, /Do not extend the probe to fill four boxes/);
		assert.match(agents[1]!.state.systemPrompt, /At the natural lesson wrap-up/);
		assert.match(agents[2]!.state.systemPrompt, /A same-session retest leaves long-term retention open/);
		for (const agent of agents) {
			assert.deepEqual(agent.state.tools.filter(tool => memoryTools.includes(tool.name)).map(tool => tool.name), enabled === false ? [] : memoryTools);
			const prompt = agent.state.systemPrompt;
			assert.match(prompt, currentEvidence);
			assert.match(prompt, /\*\*Understanding\*\*.*explain why/);
			assert.match(prompt, /\*\*Retention\*\*.*known delay.*before a reminder/);
			assert.match(prompt, /\*\*Independence\*\*.*before hints/);
			assert.match(prompt, /\*\*Transfer\*\*.*different situation/);
			assert.match(prompt, /dated example.*untested.*Never combine these into a score/);
			assert.match(prompt, /one useful next check without starting it/);
			assert.doesNotMatch(prompt, /self-preserving|Understood facts don't|committed to .instantly and safely/);
			if (enabled === false) assert.doesNotMatch(agent.state.systemPrompt, savedEvidence);
			else {
				assert.match(agent.state.systemPrompt, /## Evidence from saved sessions/);
				assert.match(agent.state.systemPrompt, /`grep_sessions` finds where a term or phrase appears/);
				assert.match(agent.state.systemPrompt, /`query_sessions` can read those locations in context/);
			}
		}
		assert.equal(reservations.length, 3);
		assert.ok(reservations.every(names => memoryTools.every(tool => names.includes(tool))));
	}
	const explicitTools = createTeacherAgent(undefined, { engine, chatId: newSession.id, sessionMemory: savedSessionMemory, tools: {} });
	assert.deepEqual(explicitTools.state.tools, []);
	assert.doesNotMatch(explicitTools.state.systemPrompt, savedEvidence);
	const bare = createTeacherAgent(undefined, { engine, chatId: newSession.id });
	assert.ok(!bare.state.tools.some(tool => memoryTools.includes(tool.name)), "no injected read port means no access");
	assert.doesNotMatch(bare.state.systemPrompt, savedEvidence);
});

test("side and research worker prompts do not inherit main-session evidence doctrine", async () => {
	const side = composeSideChatInstructions();
	assert.doesNotMatch(side, currentEvidence);
	assert.doesNotMatch(side, savedEvidence);
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage("Offline research result.")]);
	const result = await runResearcherAgent("Synthetic research task", {
		engine: { model: faux.getModel(), streamFn: (model, context, options) => {
			const prompt = getCurrentSystemPrompt(context.messages);
			assert.match(prompt, /You are a research specialist/);
			assert.doesNotMatch(prompt, currentEvidence);
			assert.doesNotMatch(prompt, savedEvidence);
			assert.ok(!getCurrentTools(context.messages).some(tool => memoryTools.includes(tool.name)));
			return faux.streamSimple(model, context, options);
		} },
	});
	assert.equal(result, "Offline research result.");
});

test("running queries see fresh saves and original side and practice evidence", async () => {
	const side = await querySavedSessions("SELECT role,anchor_message_id FROM side_messages ORDER BY message_index");
	assert.deepEqual(side.rows, [["user", "msg_teach_prose"], ["assistant", "msg_teach_prose"]]);
	const kind = await querySavedSessions(`SELECT kind FROM sessions WHERE session_id='${assistedPractice.id}'`);
	assert.deepEqual(kind.rows, [["practice"]]);
	const work = await querySavedSessions("SELECT outcome,rung,miss_class,pose_message_index FROM events WHERE kind='outcome'");
	assert.deepEqual(work.rows, [["solvedWithHints", "R1", "cue", 0]]);
	const extra = chatStore.createChat("Added after the previous SQL call");
	const fresh = await querySavedSessions(`SELECT title FROM sessions WHERE session_id='${extra.id}'`);
	assert.deepEqual(fresh.rows, [[extra.title]]);
});

test("a mobile progress request can use dated work and a hint in order, without opening a new problem", async () => {
	const chat = chatStore.createChat("Review my progress", "practice");
	chatStore.saveSettings(chat.id, { model });
	const text = "How am I doing with composite rates?";
	const input = mobileInput(chat, { action: "text", text, revision: mobileSession(chat).revision });
	assert.ok(input);
	const faux = createFauxCore({});
	const summary = [
		"Understanding. On 17 February you connected the two rates after a cue.",
		"Retention. A delayed reconstruction is untested here.",
		"Independence. You found the outer rate yourself and needed help identifying the inner rate.",
		"Transfer. Choosing the method in a different setting remains untested.",
		"Next check. Try a new setting without a cue.",
	].join("\n\n");
	faux.setResponses([
		context => {
			const prompt = getCurrentSystemPrompt(context.messages);
			assert.match(prompt, /progress summary alone.*wait for permission to practice/);
			// Exercise the date expression given to the model against the actual SQLite tool.
			const date = prompt.match(/\x60(date\(at_ms[^\x60]+\))\x60/)?.[1];
			assert.ok(date);
			const sql = `SELECT ${date},kind,text,rung FROM events WHERE session_id='${assistedPractice.id}' ORDER BY message_index,part_index`;
			return fauxAssistantMessage([fauxToolCall("query_sessions", { sql }, { id: "history" })], { stopReason: "toolUse" });
		},
		context => {
			const result = context.messages.find(m => m.role === "toolResult" && m.toolCallId === "history");
			assert.ok(result?.role === "toolResult" && result.content[0]?.type === "text");
			const { rows, coverage } = JSON.parse(result.content[0].text) as SessionQueryResult;
			assert.equal(coverage.complete, false, "an unreadable session limits the comparison");
			assert.deepEqual(rows.map(row => row[1]), ["problem", "work", "tutor_text", "work", "outcome"]);
			assert.equal(rows[1]![0], "2025-02-17");
			assert.match(String(rows[1]![2]), /I get 10/);
			assert.match(String(rows[2]![2]), /inner expression/);
			assert.equal(rows[4]![3], "R1");
			return fauxAssistantMessage(summary);
		},
	]);
	const response = await handleChatInput(chat.id, input, opts => createPracticeAgent({ chatId: chat.id, chatStore },
		{ ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	if (!response.ok) assert.fail(await response.text());
	const turn = runningTurn(chat.id);
	if (turn) await new Response(turn.subscribe()).text();
	const session = mobileSession(chatStore.getChat(chat.id)!);
	assert.equal(session.problem, undefined);
	assert.equal(session.question, undefined);
	assert.deepEqual(session.items, [{ role: "user", text }, { role: "assistant", text: summary, speechKey: speechKey(summary) }]);
});
