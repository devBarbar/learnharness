import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mobile-next-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { PATHS } = await import("../config.ts");
assert.equal(PATHS.data, process.env.LH_DATA_DIR, "isolate fixtures from the real store");
const { stores } = await import("../src/server/stores.ts");
const { mobileGet, mobilePost } = await import("../src/server/companion/mobile-api.ts");
const { startFlashcardLesson } = await import("../src/server/flashcard-lesson.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const { runningTurn, turnFailure } = await import("../src/server/turn-runs.ts");
const { lessonChecks } = await import("../src/core/retention.ts");
const { newAnswerResult, newThinkingMessage, newUserMessage, notebookAttachmentsOf } = await import("../src/core/native-messages.ts");
const { buildAnswer, questionDataFromCall } = await import("../src/core/question-core.ts");
const { changedPageAttachments } = await import("../src/core/contracts/notebook.ts");
const { newCompactionMarker } = await import("../src/core/compaction.ts");
const { isReadingRequest } = await import("../src/core/practice-evidence.ts");
const { studyObservations } = await import("../src/core/study.ts");
type LhMessage = import("../src/core/native-messages.ts").LhMessage;

const day = 86_400_000, minute = 60_000, now = Date.now();
const pageId = "pg_abcdef12";
const { chatStore, settingsStore, notebookStore, graphStore } = stores;
const vision = { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, blind = { provider: "openrouter", id: "aion-labs/aion-3.0" };
settingsStore.writeSettings({ version: 1, models: { strong: { model: vision, thinkingLevel: "low" } } });
const token = "n".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
const url = "http://localhost/api/mobile";
const get = async (query: string) => (await mobileGet(new Request(url + "?" + query, { headers }))).json();
/** Sends what the phone sends and waits until the tutor is done. */
async function post(body: Record<string, unknown>) {
	const response = await mobilePost(new Request(url, { method: "POST", headers, body: JSON.stringify(body) }));
	const turn = runningTurn(String(body.id));
	if (turn) await new Response(turn.subscribe()).text();
	return { status: response.status, body: await response.json() as { ok?: boolean; id?: string; error?: string } };
}

// The real handlers up to the provider's address. Nothing leaves the machine.
type Reply = { text?: string; tool?: string; args?: object; id?: string } | "fails";
/** Feedback always leads on to a next question. */
const graded = (text: string): Reply[] => [{ tool: "grade_recall", id: "grade", args: { grade: "partial", scorePercent: 60 } }, { text, tool: "explain", id: "next", args: task("next") }];
let replies: Reply[] = [], requests: string[] = [];
beforeEach(() => {
	replies = []; requests = [];
	mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		assert.match(request.url, /^https:\/\/openrouter\.ai\//);
		requests.push(await request.text());
		const reply = replies.shift();
		if (!reply || reply === "fails") return Response.json({ error: { message: "offline" } }, { status: 400 });
		const delta = { role: "assistant", ...(reply.text && { content: reply.text }),
			...(reply.tool && { tool_calls: [{ index: 0, id: reply.id, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] }) };
		return new Response([{ delta, finish_reason: null }, { delta: {}, finish_reason: reply.tool ? "tool_calls" : "stop" }]
			.map(choice => `data: ${JSON.stringify({ id: "offline", choices: [{ index: 0, ...choice }] })}\n\n`).join("") + "data: [DONE]\n\n",
			{ headers: { "content-type": "text/event-stream" } });
	});
});
afterEach(() => mock.restoreAll());

const call = (name: string, id: string, args: object, at = now - minute) =>
	({ ...fauxAssistantMessage([fauxToolCall(name, args as never, { id })], { stopReason: "toolUse", timestamp: at }), id: "ask-" + id }) as LhMessage;
const settled = (name: string, id: string, details: object, at = now - minute) =>
	({ id: "result-" + id, role: "toolResult", toolCallId: id, toolName: name, timestamp: at, isError: false, content: [], details }) as LhMessage;
const task = (id: string, args: object = {}) => ({ type: "check" as const, nodeId: "a", question: "Task " + id, correctAnswer: "Private solution", ...args });
const ask = (id: string, args: object = {}, at?: number) => call("explain", id, task(id, args), at);
function answered(id: string, at: number, args: object, scorePercent: number, confidence?: number): LhMessage[] {
	const result = { ...newAnswerResult(id, "explain", buildAnswer(questionDataFromCall("explain", id, task(id, args)), { text: "My answer", confidence })), id: "answer-" + id, timestamp: at + minute } as LhMessage;
	const grade = scorePercent === 100 ? "independent" : "partial";
	return [ask(id, args, at), result, call("grade_recall", "grade-" + id, { grade, scorePercent }, at + minute), settled("grade_recall", "grade-" + id, { answerId: "answer-" + id, grade, scorePercent }, at + minute)];
}
const probed = [call("probe_done", "probe", {}, 1), settled("probe_done", "probe", { ok: true }, 1)];
const due = [...probed, ...answered("start", now - 5 * day, { checkpoint: "start" }, 60, 70), ...answered("coach", now - 5 * day + 10 * minute, {}, 60),
	...answered("apply", now - 3 * day, { checkpoint: "apply" }, 50)];
function lesson(messages: LhMessage[], model = vision) {
	const { id } = chatStore.createChat("Units");
	chatStore.saveSettings(id, { model });
	chatStore.saveTree(id, { nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }], edges: [{ from: "a", to: "b" }], version: 1 });
	chatStore.saveMessages(id, messages);
	return id;
}
const posed = [call("problem", "p", { statement: "Prove it", mode: "recall", target: ["n_a"], modelSolution: "Private solution" }), settled("problem", "p", {})];
function practice(messages: LhMessage[] = posed, model = vision) {
	const { id } = chatStore.createChat("Practice", "practice");
	chatStore.saveSettings(id, { model });
	chatStore.saveMessages(id, messages);
	return id;
}
const saved = (id: string) => chatStore.getChat(id)!.messages;
const answers = (id: string, callId = "open") => saved(id).filter(m => m.role === "toolResult" && m.toolCallId === callId);
const unsent = (id: string) => changedPageAttachments(notebookStore.read(id)).length;
const write = (id: string) => notebookStore.savePage(id, { pageId, kind: "ink", image: Buffer.from("picture"), ext: "png", hasContent: true });

test("one tap on the phone opens the due check, and a refusal arrives in its own words", async () => {
	const id = lesson([...due, ask("open", { nodeId: "b" })]);
	const [first] = (await get("view=study")).next;
	assert.deepEqual([first.kind, first.id, first.title, first.question], ["check", id, "Rates", "open"]);
	const start = { action: "start-next", kind: "check", id, title: first.title, label: first.label, question: first.question };
	const before = JSON.stringify(saved(id));
	assert.deepEqual(await post({ ...start, question: "earlier", draft: "For another question" }), { status: 409, body: { error: "This check changed in the meantime. Refresh and try again.", status: 409 } });
	assert.deepEqual(await post({ ...start, draft: "x".repeat(32_001) }), { status: 400, body: { error: "This draft is too long to keep. Shorten it first.", status: 400 } });
	assert.equal((await post({ ...start, id: "chat_missing" })).status, 404);
	assert.equal((await mobilePost(new Request(url, { method: "POST", body: JSON.stringify(start) }))).status, 403);
	assert.equal(JSON.stringify(saved(id)), before);
	assert.equal(requests.length, 0);
	replies = [{ tool: "explain", id: "check", args: task("fresh", { checkpoint: "followup", correctAnswer: "Hidden until answered" }) }];
	assert.deepEqual(await post({ ...start, draft: "Half done" }), { status: 200, body: { id } });
	const session = await get("id=" + id);
	assert.deepEqual([session.question.id, session.aside], ["check", "open"]);
	assert.ok(session.question.check > 0);
	assert.ok(session.items.some((i: { text: string }) => i.text === "Set aside for a check\n\nHalf done"));
	assert.doesNotMatch(JSON.stringify(session), /Hidden until answered/);
	// A second device taps the same card. The check is open already.
	assert.deepEqual(await post(start), { status: 200, body: { id } });
	assert.equal(requests.length, 1);
});

test("handwriting alone is an answer, for a question and for a practice problem", async () => {
	for (const [id, action, target] of [[lesson([...probed, ask("open")]), "answer", "open"], [practice(), "thinking", "p"]] as const) {
		write(id);
		const before = await get("id=" + id);
		assert.equal(before.pages, 1);
		replies = [{ text: "Thank you." }];
		assert.deepEqual(await post({ id, action, target, revision: before.revision, text: " ", handwritten: true }), { status: 200, body: { ok: true } });
		const sent = saved(id).flatMap(notebookAttachmentsOf);
		assert.deepEqual(sent.map(a => a.pageId), [pageId]);
		assert.match(requests.at(-1)!, /data:image\/png;base64,/, "the tutor gets the picture");
		assert.equal(unsent(id), 0);
		const session = await get("id=" + id);
		assert.equal(session.pages, 0);
		assert.equal(session.items.filter((i: { role: string; text: string }) => i.role === "user" && i.text === "Handwritten answer").length, 1);
	}
});

test("handwriting nobody could read is refused with the reason, and nothing is saved or marked as sent", async () => {
	const nothing = /nothing new in the notebook/, missing = /page couldn’t be read/, unseen = /model can’t read handwriting/;
	for (const kind of ["answer", "thinking"] as const) {
		const open = (model = vision) => kind === "answer" ? lesson([...probed, ask("open")], model) : practice(posed, model);
		const send = async (id: string, reason: RegExp, pages: number) => {
			const before = JSON.stringify(saved(id));
			const { status, body } = await post({ id, action: kind, target: kind === "answer" ? "open" : "p", revision: (await get("id=" + id)).revision, text: "", handwritten: true });
			assert.equal(status, 409);
			assert.match(body.error!, reason);
			assert.equal(JSON.stringify(saved(id)), before);
			assert.equal(unsent(id), pages);
			assert.equal((await get("id=" + id)).failed, false);
		};
		await send(open(), nothing, 0);
		const used = open();
		write(used);
		notebookStore.markSent(used, changedPageAttachments(notebookStore.read(used)));
		await send(used, nothing, 0);
		const gone = open();
		write(gone);
		const [picture] = changedPageAttachments(notebookStore.read(gone));
		fs.rmSync(path.join(PATHS.data, "notebooks", gone, picture!.file));
		await send(gone, missing, 1);
		const other = open(blind);
		write(other);
		await send(other, unseen, 1);
	}
	assert.equal(requests.length, 0);
	// Without the flag an empty answer never gets that far.
	const id = lesson([...probed, ask("open")]);
	write(id);
	assert.match((await post({ id, action: "answer", target: "open", revision: (await get("id=" + id)).revision, text: "" })).body.error!, /answer is incomplete/);
});

test("“I don’t know” keeps what was written and counts as 0%", async () => {
	const id = lesson([...probed, ask("open", { checkpoint: "start" })]);
	replies = [{ text: "Let’s look at it together." }];
	assert.equal((await post({ id, action: "answer", target: "open", revision: (await get("id=" + id)).revision, text: "Something with metres", dontKnow: true })).status, 200);
	const [answer] = answers(id) as { details: Record<string, unknown> }[];
	assert.equal(answer!.details.dontKnow, true);
	assert.equal(answer!.details.thinking, "Something with metres");
	const [check] = lessonChecks(chatStore.getChat(id)!);
	assert.deepEqual([check!.scorePercent, check!.needsGrade], [0, false]);
	const { items } = await get("id=" + id);
	assert.ok(items.some((i: { role: string; text: string }) => i.role === "user" && i.text === "I don’t know\n\nSomething with metres"));
});

test("a turn that failed can be tried again from the phone without answering twice", async () => {
	const id = lesson([...probed, ask("open")]);
	const healthy = await get("id=" + id);
	assert.deepEqual([healthy.failed, healthy.canRetry], [false, false]);
	assert.equal((await post({ id, action: "retry", revision: healthy.revision })).status, 409);
	replies = ["fails"];
	assert.equal((await post({ id, action: "answer", target: "open", revision: healthy.revision, text: "My answer" })).status, 200);
	const failed = await get("id=" + id);
	assert.deepEqual([failed.failed, failed.canRetry], [true, true]);
	assert.equal((await post({ id, action: "retry", revision: healthy.revision })).status, 409, "stale");
	replies = graded("Good.");
	assert.equal((await post({ id, action: "retry", revision: failed.revision })).status, 200);
	assert.equal(answers(id).length, 1);
	assert.equal(lessonChecks(chatStore.getChat(id)!)[0]!.scorePercent, 60, "the answer gets its grade");
	const done = await get("id=" + id);
	assert.deepEqual([done.failed, done.canRetry, done.items.at(-1).text], [false, false, "Good."]);
});

test("an answer that never got a reply can go on, also behind a summary", async () => {
	const open = [...probed, ask("open"), newAnswerResult("open", "explain", buildAnswer(questionDataFromCall("explain", "open", task("open")), { text: "My answer" }))];
	const marker = newCompactionMarker("Summary", { firstKeptMessageId: open[0]!.id, tokensBefore: 9, at: new Date(now).toISOString() });
	for (const messages of [open, [...open, marker], [...posed, newThinkingMessage("p", "My work")], [newUserMessage("Teach me rates")]]) {
		const id = messages[0] === posed[0] ? practice(messages) : lesson(messages);
		const waiting = await get("id=" + id);
		assert.deepEqual([waiting.failed, waiting.canRetry], [true, true]);
		replies = messages.includes(open.at(-1)!) ? graded("Here is your feedback.") : [{ text: "Here is your feedback." }];
		assert.equal((await post({ id, action: "retry", revision: waiting.revision })).status, 200);
		assert.deepEqual(saved(id).slice(0, messages.length).map(m => m.id), messages.map(m => m.id));
		assert.ok(saved(id).slice(messages.length).every(m => m.role === "assistant" || (m.role === "toolResult" && m.toolName === "grade_recall")), "nothing is sent twice");
		const done = await get("id=" + id);
		assert.deepEqual([done.failed, done.canRetry, done.items.at(-1).text], [false, false, "Here is your feedback."]);
	}
	// The learner's turn, a skipped question and a finished reply owe nothing.
	for (const messages of [probed, [...probed, ask("open")], [...probed, ...answered("graded", now - minute, {}, 60), { ...fauxAssistantMessage([fauxText("Good.")]), id: "end" } as LhMessage], posed])
		assert.equal((await get("id=" + (messages === posed ? practice() : lesson(messages)))).canRetry, false);
});

test("with two questions at once, answering the first is no failed reply", async () => {
	const both = { ...ask("one"), content: [...(ask("one").content as object[]), ...(ask("two", { nodeId: "b" }).content as object[])] } as LhMessage;
	const id = lesson([...probed, both]);
	const first = await get("id=" + id);
	assert.equal((await post({ id, action: "answer", target: first.question.id, revision: first.revision, text: "Mine" })).status, 200);
	const session = await get("id=" + id);
	assert.deepEqual([session.question.id, session.failed, session.canRetry], ["two", false, false]);
	assert.equal((await post({ id, action: "retry", revision: session.revision })).status, 409);
	assert.equal(requests.length, 0, "the tutor waits for the second answer");
});

test("a failure right after saving leaves one answer and offers to try again", async () => {
	const id = lesson([...probed, ask("open")]);
	const save = chatStore.saveMessages;
	const saving = mock.method(chatStore, "saveMessages", (...args: Parameters<typeof save>) => {
		save(...args);
		mock.method(crypto, "randomUUID", () => { throw Error("stopped"); }, { times: 1 });
	});
	const body = { id, action: "answer", target: "open", revision: (await get("id=" + id)).revision, text: "My answer" };
	assert.deepEqual(await post(body), { status: 200, body: { ok: true } }, "it is saved, so the phone must not offer the text again");
	saving.mock.restore();
	assert.equal(turnFailure(id), "Failed to start the turn");
	assert.equal(requests.length, 0);
	const failed = await get("id=" + id);
	assert.deepEqual([failed.failed, failed.canRetry], [true, true]);
	assert.equal((await post({ ...body, revision: failed.revision })).status, 409);
	replies = graded("Good.");
	assert.equal((await post({ id, action: "retry", revision: failed.revision })).status, 200);
	assert.equal(answers(id).length, 1);
	assert.deepEqual(lessonChecks(chatStore.getChat(id)!).map(c => c.scorePercent), [60]);
	assert.equal((await get("id=" + id)).failed, false);
});

test("a save in the background doesn’t cost an answer, another open question does", async () => {
	for (const [make, action, target, question] of [[() => lesson([...probed, ask("open")]), "answer", "open", "Task open"], [practice, "thinking", "p", "Prove it"]] as const) {
		const id = make();
		const { revision } = await get("id=" + id);
		chatStore.saveMessages(id, [...saved(id), newCompactionMarker("Summary", { firstKeptMessageId: saved(id)[0]!.id, tokensBefore: 9, at: new Date(now).toISOString() })]);
		assert.notEqual((await get("id=" + id)).revision, revision);
		const body = { id, action, target, revision, text: "My answer", question };
		const before = JSON.stringify(saved(id));
		// 1.16 sends no question, so only the revision vouches for it.
		for (const change of [{ question: undefined }, { question: "Another task" }, { target: "earlier" }])
			assert.equal((await post({ ...body, ...change })).status, 409);
		assert.equal(JSON.stringify(saved(id)), before);
		replies = [{ text: "Good." }];
		assert.equal((await post(body)).status, 200);
	}
});

test("the phone knows by its own ID whether an answer arrived", async () => {
	// Another device started a check while this answer was on its way. Its words are in the lesson all the same.
	const id = lesson([...due, ask("open", { nodeId: "b" })]);
	const { revision } = await get("id=" + id);
	const [first] = (await get("view=study")).next;
	replies = [{ tool: "explain", id: "check", args: task("fresh", { checkpoint: "followup" }) }];
	await post({ action: "start-next", kind: "check", id, title: first.title, label: first.label, question: "open", draft: "My answer" });
	const mine = { id, action: "answer", target: "open", revision, text: "My answer", question: "Task open", submissionId: "11111111-refused" };
	assert.equal((await post(mine)).status, 409);
	assert.deepEqual((await get("id=" + id)).arrived, []);
	// Saved. The reply to the phone may get lost, the ID stays with the answer. The tutor never sees it.
	replies = graded("Good.");
	const session = await get("id=" + id);
	assert.equal((await post({ ...mine, target: "check", revision: session.revision, question: session.question.question, submissionId: "22222222-saved" })).status, 200);
	assert.deepEqual((await get("id=" + id)).arrived, ["22222222-saved"]);
	assert.doesNotMatch(requests.join(), /22222222/);

	const drill = practice(), talk = lesson(probed);
	for (const [chat, body] of [[drill, { action: "thinking", target: "p" }], [talk, { action: "text" }]] as const) {
		replies = [{ text: "Go on." }];
		assert.equal((await post({ id: chat, ...body, revision: (await get("id=" + chat)).revision, text: "Mine", submissionId: "33333333-" + body.action })).status, 200);
		assert.deepEqual((await get("id=" + chat)).arrived, ["33333333-" + body.action]);
	}
	// Anything else is no ID.
	replies = [{ text: "Go on." }];
	assert.equal((await post({ id: talk, action: "text", revision: (await get("id=" + talk)).revision, text: "More", submissionId: "<script>" })).status, 200);
	assert.deepEqual((await get("id=" + talk)).arrived, ["33333333-text"]);
});

test("only a confidence the learner chose is stored", async () => {
	for (const [confidence, stored] of [[undefined, undefined], [null, undefined], [0, 0], [50, 50]]) {
		const id = lesson([...probed, ask("open")]);
		replies = [{ text: "Good." }];
		assert.equal((await post({ id, action: "answer", target: "open", revision: (await get("id=" + id)).revision, text: "My answer", confidence })).status, 200);
		const [answer] = answers(id) as { details: object }[];
		assert.equal("confidence" in answer!.details, stored !== undefined);
		assert.equal((answer!.details as { confidence?: number }).confidence, stored);
		assert.equal(lessonChecks(chatStore.getChat(id)!)[0]!.confidence, stored);
	}
});

test("asking for an unreadable line again is no help, any other wording is", async () => {
	const english = "✎ I can’t read line 2 on page 1. Please write it again.", german = "✎ Ich kann Zeile 2 auf Seite 1 nicht lesen. Bitte schreib sie noch einmal.";
	const helping = [english + " Check the units.", "I can’t read line 2 on page 1. Please write it again.", "✎ I can’t read line 2 on page 1. Did you mean 12?", english + "\n\n" + german, "✎ I can’t read the line where you divide by 3. Please write it again."];
	for (const text of [english, german, "✎ I can't read line 12. Please write it again.", " " + english + "\n"]) assert.ok(isReadingRequest(text), text);
	for (const text of helping) assert.ok(!isReadingRequest(text), text);
	for (const [text, independent] of [[english, true], [german, true], ...helping.map(t => [t, false] as const)] as const) {
		const id = practice();
		write(id);
		const send = async (work: object) => assert.equal((await post({ id, action: "thinking", target: "p", revision: (await get("id=" + id)).revision, ...work })).status, 200);
		replies = [{ text }];
		await send({ text: "", handwritten: true });
		assert.equal((await get("id=" + id)).problem.id, "p", "the problem stays open");
		replies = [{ tool: "conclude", id: "c", args: { outcome: "solved", verdict: "Correct", rung: null, missClass: null, retest: false } }, { text: "Well done." }];
		await send({ text: "Line 2 again" });
		assert.equal(studyObservations(chatStore.getChat(id)!, new Map())[0]?.independent, independent, text);
	}
});

test("the installed 1.16 app still saves its settings", async () => {
	const { PATCH } = await import("../app/api/settings/preferences/route.ts");
	const patch = async (body: object) => {
		const response = await PATCH(new Request("http://localhost/api/settings/preferences", { method: "PATCH", body: JSON.stringify(body) }));
		assert.equal(response.status, 200);
		return response.json();
	};
	// Sent at every launch, then by the switch it still has.
	const first = await patch({ seed: true, reading: { paperStyle: "system", readSize: 1, showConfidence: true } });
	assert.deepEqual([first.reading.showConfidence, first.autoRead], [true, false]);
	assert.equal((await patch({ reading: { showConfidence: false } })).reading.showConfidence, false);
	assert.equal((await patch({ seed: true, reading: { showConfidence: true } })).reading.showConfidence, false);
});

// What ios/Study.swift of 1.16 (865dfa67) decodes. A missing field, a null or a
// fraction in an Int makes its whole Progress screen fail.
type Shape = "String" | "Int" | "Double" | "Bool" | `${"String" | "Int" | "Double" | "Bool"}?` | [Shape] | { map: Shape } | { maybe: Shape } | { fields: Record<string, Shape> };
const all = (names: string, shape: Shape) => Object.fromEntries(names.split(" ").map(name => [name, shape]));
const some = (fields: Record<string, Shape>): Shape => ({ maybe: { fields } });
const gains = some({ ...all("topics answers gain timedAnswers timedTopics", "Int"), timedMs: "Double", ...all("perTen perHour", "Double?") });
const progressShape: Shape = { fields: { ...all("id title", "String"), ...all("delayed independent rated", "Int"), ...all("confidence score", "Int?"),
	efficiency: gains, targetDate: "String?", targetReached: "Bool?", finalWindow: "Double?",
	teaching: some({ mode: "String", revision: "Int", rows: [{ fields: { efficiency: gains, method: "String", ...all("solved scored total", "Int") } }],
		trials: [{ fields: { ...all("id title method", "String"), baseline: "Int", result: some({ independent: "Bool", ...all("score hours", "Int") }) } }] }),
	next: some({ ...all("label title", "String"), reason: "String?", ready: "Bool", followUp: "Bool?", due: "Double" }),
	topics: [{ fields: { ...all("id title", "String"), checks: "Int", latest: "String?",
		attempts: [{ fields: { ...all("id kind result", "String"), question: "String?", at: "Double", ...all("score confidence elapsed gap change", "Int?") } }] } }] } };
const stats: Shape = { fields: { ...all("count rated held", "Int"), confidence: "Int?", bands: [{ fields: { label: "String", ...all("held total", "Int") } }] } };
const studyShape: Shape = { fields: { efficiency: gains, cards: some(all("active rated again reviews", "Int")), sessions: { maybe: [progressShape] },
	concepts: [{ fields: { ...all("id name statement next", "String"), ...all("dimensions related sources", ["String"]), priority: "Int" } }],
	timeline: [{ fields: { ...all("chatId label detail", "String"), at: "Double", concepts: ["String"], confidence: "Int?", correct: "Bool?" } }],
	mix: ["String"], ...all("confident misses", "Int"), titles: { maybe: { map: "String" } }, folders: { maybe: { map: { fields: { subject: "String", path: ["String"] } } } },
	retention: some({ ...all("personal target", "Double"), ...all("stats first repeated", stats), topics: [{ fields: { ...all("chatId nodeId title", "String"), ...all("last due interval", "Double"),
		attempts: [{ fields: { ...all("at gap", "Double"), ...all("task grade", "String"), confidence: "Int?" } }] } }] }),
	sky: some({ start: "String", radius: "Double", ...all("unit today size", "Int"), ...all("slots links", [["Int"]]),
		marks: [{ fields: { slot: "Int", date: "String", lessons: ["String"] } }],
		lessons: [{ fields: { ...all("id kind title", "String"), ...all("x y r at", "Double"), ...all("target next weakest", "String?"), ...all("edges work", [["Int"]]),
			topics: [{ fields: { ...all("id title level next", "String"), ...all("mock struggling", "Bool"), practice: "Int", ...all("score change", "Int?"), ...all("latest reason", "String?"),
				due: "Double?", ...all("x y", "Double"), steps: [{ fields: { at: "Double", level: "String" } }] } }] } }],
		subjects: { maybe: [{ fields: { ...all("id name", "String"), ...all("x y r", "Double"), lessons: ["Int"] } }] }, borders: { maybe: [["Double"]] },
		ideas: [{ fields: { id: "String", ...all("lesson size", "Int"), topic: "Int?", ...all("x y at", "Double") } }] }) } };
/** Returns the paths Swift would fail on, and notes every list that had something to check. */
function misfits(value: unknown, shape: Shape, at = "study", seen = new Set<string>()): string[] {
	if (typeof shape === "string") {
		const type = shape.replace("?", "");
		if (value == null) return shape.endsWith("?") ? [] : [at];
		const fits = type === "String" ? typeof value === "string" : type === "Bool" ? typeof value === "boolean" : type === "Int" ? Number.isSafeInteger(value) : Number.isFinite(value);
		return fits ? [] : [at];
	}
	if ("maybe" in shape) return value == null ? [] : misfits(value, shape.maybe, at, seen);
	if (Array.isArray(shape)) {
		if (!Array.isArray(value)) return [at];
		if (value.length) seen.add(at);
		return value.flatMap(item => misfits(item, shape[0], at + "[]", seen));
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) return [at];
	if ("map" in shape) return Object.values(value).flatMap(item => misfits(item, shape.map, at + ".*", seen));
	return Object.entries(shape.fields).flatMap(([key, field]) => misfits((value as Record<string, unknown>)[key], field, at + "." + key, seen));
}

test("the installed 1.16 app can read the study view", async () => {
	const id = lesson([...due, ...answered("later", now - minute, { checkpoint: "followup" }, 100, 90)]);
	const dated = lesson([...probed, ...answered("other", now - 2 * day, { nodeId: "b" }, 60)]);
	const { status } = await post({ id: dated, action: "set-target-date", targetDate: new Date(now + 9 * day).toISOString().slice(0, 10), previous: null });
	assert.equal(status, 200);
	assert.equal((await post({ id: dated, action: "set-paused", paused: true })).status, 200);
	assert.equal((await get("view=session-progress&id=" + dated)).paused, true);
	assert.ok(!(await get("view=study")).next.some((s: { id?: string }) => s.id === dated));
	assert.equal((await post({ id: dated, action: "set-paused", paused: false })).status, 200);
	for (const n of ["a", "b"]) graphStore.appendNode({ id: "n_" + n, name: n, statement: "Statement " + n, aliases: [], createdAt: new Date(now - day).toISOString(), provenance: [{ chatId: id, messageId: "answer-start" }] });
	const study = await get("view=study"), seen = new Set<string>();
	assert.deepEqual(misfits(study, studyShape, "study", seen), []);
	for (const list of ["sessions", "sessions[].topics", "sessions[].topics[].attempts", "concepts", "timeline", "retention.topics", "retention.topics[].attempts", "sky.lessons", "sky.lessons[].topics", "sky.lessons[].topics[].steps", "sky.ideas", "sky.marks"])
		assert.ok(seen.has("study." + list), list + " needs an example");
	// The check itself notices what Swift would.
	const { concepts: _, ...without } = study;
	assert.deepEqual(misfits({ ...without, misses: 0.5 }, studyShape), ["study.concepts", "study.misses"]);
});

test("a forgotten flashcard opens a regular Teach turn with the exact cue, knowledge and one history entry", async () => {
	const propositionId = "n_wavelength";
	const source = chatStore.createChat("Waves");
	graphStore.appendNode({ id: propositionId, name: "Wavelength", statement: "Distance over one spatial period.",
		createdAt: new Date().toISOString(), aliases: [], provenance: [{ chatId: source.id, messageId: "original" }] });
	let destination: string | undefined;
	const card = { name: "Wavelength", question: "How far apart are two successive crests?", answer: "One wavelength.",
		propositionId, remember(id: string) { assert.equal(destination, undefined); destination = id; } };
	replies = [{ text: "What do you remember about waves?" }];
	const first = await startFlashcardLesson(card);
	assert.ok(destination && first.id === destination);
	const turn = runningTurn(destination);
	if (turn) await new Response(turn.subscribe()).text();
	const chat = chatStore.getChat(destination)!;
	assert.equal(chat.kind, undefined);
	assert.deepEqual(chat.settings?.model, vision);
	assert.equal(chat.settings?.thinkingLevel, "low");
	assert.equal(chat.messages[0]?.role, "custom");
	assert.match(JSON.stringify(chat.messages[0]), /Distance over one spatial period/);
	const users = chat.messages.filter(m => m.role === "user");
	assert.equal(users.length, 1);
	for (const text of [card.name, card.question, card.answer, "in my own words"]) assert.ok(JSON.stringify(users).includes(text));
	assert.ok(requests.some(req => req.includes(card.question) && req.includes(card.answer) && req.includes("probe_done")));
	assert.match(JSON.stringify((await get("id=" + destination)).items), /What do you remember about waves/);
	const count = requests.length;
	assert.deepEqual(await startFlashcardLesson({ ...card, lessonId: destination }), first);
	assert.equal(requests.length, count);
	assert.equal(chatStore.listChats().filter(c => c.id === destination).length, 1);
});

test("retry after refused admission uses the same lesson, even without graph context", async () => {
	let lessonId: string | undefined;
	const card = { name: "Written by hand", question: "Why?", answer: "A short answer.",
		remember(id: string) { assert.equal(lessonId, undefined); lessonId = id; } };
	const refused = await startFlashcardLesson(card, async () => new Response(null, { status: 503 }));
	assert.ok(lessonId && refused.error);
	assert.deepEqual(saved(lessonId), []);
	replies = [{ text: "Let’s work it out." }];
	const result = await startFlashcardLesson({ ...card, lessonId });
	assert.equal(result.id, lessonId);
	const turn = runningTurn(lessonId);
	if (turn) await new Response(turn.subscribe()).text();
	assert.equal(saved(lessonId)[0]?.role, "user");
	assert.equal(saved(lessonId).filter(m => m.role === "user").length, 1);
});

test("Explain uses the linked German teaching passage even with an English card and English dictation", async () => {
	const privatePassage = "Bei einer Schwingung ist die Frequenz die Anzahl der Wiederholungen pro Sekunde.";
	const chatId = lesson([
		{ ...fauxAssistantMessage([fauxText("This is an earlier section of the course on a different topic.")]), id: "before" } as LhMessage,
		call("send_to_user", "passage", { message: privatePassage }),
	]);
	chatStore.saveSpokenLanguage(chatId, "en");
	const source = { chatId, messageId: "ask-passage" };
	const propositionId = "n_frequency";
	const card = { name: "Frequency", question: "How is frequency measured?", answer: "In hertz.",
		source, propositionId, remember() {} };
	graphStore.appendNode({ id: propositionId, name: card.name, statement: "Frequency is measured in hertz.",
		createdAt: new Date().toISOString(), aliases: [], provenance: [source] });
	replies = [{ text: "Stell dir eine schwingende Saite vor." }];
	const { id } = await startFlashcardLesson(card);
	assert.ok(id);
	const turn = runningTurn(id);
	if (turn) await new Response(turn.subscribe()).text();
	const opener = JSON.stringify(saved(id).find(m => m.role === "user"));
	assert.match(opener, /auf Deutsch/);
	assert.doesNotMatch(opener, /I drew a blank|Reference answer/);
	assert.ok(opener.includes(card.question) && opener.includes(card.answer));
	assert.equal(requests.length, 1);
	assert.ok(requests[0]!.includes("auf Deutsch") && requests[0]!.includes("probe_done"));
	assert.ok(!requests[0]!.includes(privatePassage));
	assert.match(JSON.stringify((await get("id=" + id)).items), /schwingende Saite/);
	assert.equal(chatStore.getChat(chatId)?.spokenLanguage, "en");
});

test("Explain detects the original notes or the card itself without translating the question or answer", async () => {
	const sample = "Eine Vorlesung über die Grundlagen der Thermodynamik und den Zusammenhang von Wärme und Arbeit.";
	for (const { question, answer, source, expected } of [
		{ question: "What is heat?", answer: "Energy in transit.", source: { sample }, expected: /auf Deutsch/ },
		{ question: "Was ist eine Ableitung?", answer: "The instantaneous rate of change.", expected: /auf Deutsch/ },
		{ question: "What is a derivative?", answer: "Die momentane Änderungsrate.", expected: /in English/ },
		{ question: "ATP?", answer: "Es dient der Zelle als kurzfristiger Energiespeicher.", expected: /auf Deutsch/ },
		{ question: "Overfitting?", answer: "Das Modell passt sich zu stark an die Trainingsdaten an.", expected: /auf Deutsch/ },
		{ question: "Machine Learning", answer: "Dabei lernt ein Computer anhand von Beispielen.", expected: /auf Deutsch/ },
		{ question: "¿Qué es la fotosíntesis?", answer: "Un proceso biológico.", expected: /in Spanish/ },
		{ question: "Was beschreibt die Gleichung $F = m a$?", answer: "Kraft.", source: { chatId: "chat_missing", messageId: "" }, expected: /auf Deutsch/ },
	]) {
		let opener = "";
		await startFlashcardLesson({ name: "Science", question, answer, source, remember() {} }, async (_id, input) => {
			if (input.type === "text") opener = input.text;
			return new Response(null);
		});
		assert.match(opener, expected);
		assert.ok(opener.includes(question) && opener.includes(answer));
		assert.ok(!opener.includes(sample));
	}
});
