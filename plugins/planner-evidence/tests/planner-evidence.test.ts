import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type { ChatRecord, PluginBackendContext } from "learnharness-plugin-api";
import { start } from "../src/backend.ts";
import { MAX_EVENT_ID_LENGTH, TOKEN_VARIABLE, URL_VARIABLE, type PlannerConfig } from "../src/contract.ts";
import { deriveEvents, eventId } from "../src/events.ts";
import { createEvidencePusher, readPlannerConfig } from "../src/push.ts";
import { STATE_FILENAME, UnsupportedFormatVersionError, readState, writeState } from "../src/storage.ts";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const BASE_TIME = Date.parse("2026-11-25T08:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const TOKEN = "tok_planner-evidence-test-secret";
const CONFIG: PlannerConfig = { url: "https://planner.test", token: TOKEN };
const SECRET = "SECRET-TRANSCRIPT-TEXT";

type SessionMessage = ChatRecord["messages"][number];
type ServerEvent = Parameters<Parameters<PluginBackendContext["events"]["on"]>[0]>[0];

function userMsg(id: string, timestamp: number, text = SECRET): SessionMessage {
  return { id, role: "user", content: text, timestamp } as SessionMessage;
}

function assistantMsg(id: string, timestamp: number, content: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): SessionMessage {
  return {
    id,
    role: "assistant",
    content,
    api: "faux",
    provider: "faux",
    model: "faux",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "toolUse",
    timestamp,
    ...extra,
  } as unknown as SessionMessage;
}

function toolCall(id: string, name: string, args: Record<string, unknown> = {}) {
  return { type: "toolCall", id, name, arguments: args };
}

function toolResultMsg(id: string, timestamp: number, toolCallId: string, toolName: string, details: unknown, isError = false): SessionMessage {
  return {
    id,
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text: SECRET }],
    details,
    isError,
    timestamp,
  } as unknown as SessionMessage;
}

function markerMsg(id: string, timestamp: number, customType: string, details: unknown = {}): SessionMessage {
  return { id, role: "custom", customType, content: SECRET, display: true, details, timestamp } as unknown as SessionMessage;
}

/** A graded answer as the question dock saves it in the tool result's details. */
function answerDetails(kind: "quiz" | "ask" | "explain", tool: string, answeredAt: number, extra: Record<string, unknown> = {}) {
  return {
    kind,
    tool,
    questionText: SECRET,
    options: [{ index: 1, label: SECRET }],
    dontKnow: false,
    answers: [{ label: SECRET, value: SECRET, index: 1 }],
    thinking: SECRET,
    correct: false,
    confidence: 70,
    answeredAt: iso(answeredAt),
    ...extra,
  };
}

function makeSession(id: string, messages: SessionMessage[], kind?: ChatRecord["kind"]): ChatRecord {
  return { id, title: SECRET, createdAt: iso(BASE_TIME), updatedAt: iso(BASE_TIME), messages, ...(kind ? { kind } : {}) };
}

/** A teaching session: answers, a skipped question, a failed call and host scaffolding. */
function teachingSession(id = "chat_teach"): ChatRecord {
  const t = BASE_TIME;
  return makeSession(id, [
    userMsg("msg_goal", t),
    assistantMsg("msg_a1", t + 1_000, [toolCall("call_probe", "probe", { question: SECRET })]),
    toolResultMsg("msg_probe_answer", t + 2 * MINUTE + 80, "call_probe", "probe", answerDetails("quiz", "probe", t + 2 * MINUTE, { correct: true })),
    assistantMsg("msg_a2", t + 3 * MINUTE, [toolCall("call_ask", "ask_user_question", { question: SECRET })]),
    toolResultMsg("msg_ask_dismissed", t + 4 * MINUTE, "call_ask", "ask_user_question", {
      kind: "ask", questionText: SECRET, dontKnow: false, answers: [], dismissed: true, answeredAt: iso(t + 4 * MINUTE),
    }),
    markerMsg("steer_probe_chat_teach", t + 5 * MINUTE, "probe-handoff", { chatId: id }),
    markerMsg("pb_1", t + 5 * MINUTE, "plan-block", { planCallId: "call_plan", block: {} }),
    markerMsg("steer_job_1", t + 5 * MINUTE, "subagent-steer", { jobId: "job_1", kind: "pdf" }),
    assistantMsg("msg_a3", t + 6 * MINUTE, [toolCall("call_say", "send_to_user", { message: SECRET }), toolCall("call_quiz", "quiz", { question: SECRET })]),
    toolResultMsg("msg_say", t + 6 * MINUTE, "call_say", "send_to_user", null),
    toolResultMsg("msg_quiz_answer", t + 7 * MINUTE + 40, "call_quiz", "quiz", answerDetails("quiz", "quiz", t + 7 * MINUTE)),
    assistantMsg("msg_a4", t + 8 * MINUTE, [toolCall("call_explain", "explain", { question: SECRET })]),
    toolResultMsg("msg_explain_failed", t + 9 * MINUTE, "call_explain", "explain", { questionRecovery: true }, true),
    assistantMsg("msg_a5", t + 10 * MINUTE, [toolCall("call_code", "coding_question", { prompt: SECRET })]),
    toolResultMsg("msg_code_answer", t + 12 * MINUTE + 20, "call_code", "coding_question", {
      kind: "plugin-question", questionId: "q_1", pluginId: "coding-questions", typeId: "code", contractVersion: 1,
      answer: { code: SECRET }, grading: { result: { passed: false } }, answeredAt: iso(t + 12 * MINUTE),
    }),
    assistantMsg("msg_a6", t + 13 * MINUTE, [toolCall("call_code_2", "coding_question", { prompt: SECRET })]),
    toolResultMsg("msg_code_cancelled", t + 14 * MINUTE, "call_code_2", "coding_question", {
      kind: "plugin-question-cancelled", questionId: "q_2", reason: "dismissed",
      occurrence: { messageId: "msg_a6", contentIndex: 0, toolCallId: "call_code_2", toolName: "coding_question" },
    }),
    userMsg("msg_follow_up", t + 15 * MINUTE),
  ]);
}

/** A practice session: one concluded problem, one dismissed problem, one refused conclude. */
function practiceSession(id = "chat_practice"): ChatRecord {
  const t = BASE_TIME + HOUR;
  return makeSession(id, [
    markerMsg("msg_context", t, "graph-context", { propositions: [], chains: [] }),
    userMsg("msg_start", t + 1_000),
    assistantMsg("msg_p1", t + MINUTE, [toolCall("call_problem_1", "problem", { statement: SECRET, modelSolution: SECRET })]),
    toolResultMsg("msg_p1_ack", t + MINUTE, "call_problem_1", "problem", null),
    markerMsg("msg_thinking", t + 3 * MINUTE, "practice-thinking", { problemCallId: "call_problem_1", text: SECRET }),
    markerMsg("msg_submission", t + 5 * MINUTE, "plugin-problem-submission", { kind: "plugin-problem-submission", submission: SECRET }),
    assistantMsg("msg_c1", t + 6 * MINUTE, [toolCall("call_conclude_1", "conclude", { outcome: "solvedWithHints", verdict: SECRET, rung: "R1", missClass: null, retest: false })]),
    toolResultMsg("msg_c1_ack", t + 6 * MINUTE + 500, "call_conclude_1", "conclude", null),
    markerMsg("msg_next", t + 8 * MINUTE, "practice-next"),
    assistantMsg("msg_p2", t + 9 * MINUTE, [toolCall("call_problem_2", "problem", { statement: SECRET })]),
    toolResultMsg("msg_p2_ack", t + 9 * MINUTE, "call_problem_2", "problem", null),
    markerMsg("msg_dismissed", t + 10 * MINUTE, "problem-dismissed", { problemCallId: "call_problem_2" }),
    assistantMsg("msg_c2", t + 11 * MINUTE, [toolCall("call_conc_call_problem_2", "conclude", { outcome: "dismissed" })], { provider: "synthetic", model: "synthetic-conclude" }),
    toolResultMsg("msg_c2_ack", t + 11 * MINUTE, "call_conc_call_problem_2", "conclude", { outcome: "dismissed", problemCallId: "call_problem_2" }),
    assistantMsg("msg_c3", t + 12 * MINUTE, [toolCall("call_conclude_3", "conclude", { outcome: "solved", verdict: SECRET, rung: null, missClass: null, retest: false })]),
    toolResultMsg("msg_c3_refused", t + 12 * MINUTE, "call_conclude_3", "conclude", { tool: "conclude", problems: ["no active problem to conclude"] }, true),
  ], "practice");
}

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  rawBody: string;
  body: { events: Array<Record<string, unknown>> };
}

function fakeFetch(respond: (call: FetchCall, index: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const rawBody = String(init?.body);
    const call: FetchCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      rawBody,
      body: JSON.parse(rawBody) as FetchCall["body"],
    };
    calls.push(call);
    return respond(call, calls.length - 1);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const acceptedResponse = () => new Response(JSON.stringify({ date: "2026-11-25", learning: { minutes: 12, answers: 3 }, proved: [{ kind: "task", id: "task_1" }] }), { status: 200 });
const statusResponse = (status: number) => new Response(JSON.stringify({ error: "nope" }), { status });
const unreachable = (): never => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };

interface Harness {
  dataDirectory: string;
  sessions: Map<string, ChatRecord>;
  logs: string[];
  clock: { now: number };
  pusher(fetch: typeof globalThis.fetch, config?: PlannerConfig | null): ReturnType<typeof createEvidencePusher>;
  state(): ReturnType<typeof readState>;
  cleanup(): void;
}

function createHarness(sessions: ChatRecord[], now = BASE_TIME + 3 * HOUR): Harness {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-planner-evidence-test-"));
  const harness: Harness = {
    dataDirectory,
    sessions: new Map(sessions.map(session => [session.id, session])),
    logs: [],
    clock: { now },
    pusher(fetch, config = CONFIG) {
      // A new pusher over the same directory is what a server restart looks like.
      return createEvidencePusher({
        dataDirectory,
        getSession: id => harness.sessions.get(id) ?? null,
        config: () => config,
        fetch,
        now: () => harness.clock.now,
        timeZone: () => "Europe/Berlin",
        log: line => { harness.logs.push(line); },
      });
    },
    state: () => readState(dataDirectory),
    cleanup: () => fs.rmSync(dataDirectory, { recursive: true, force: true }),
  };
  return harness;
}

const sentIds = (calls: FetchCall[]) => calls.flatMap(call => call.body.events.map(event => event.id));

describe("Deriving events from a session record", () => {
  it("counts each given answer at its answeredAt, not skipped or failed questions", () => {
    const events = deriveEvents(teachingSession()).filter(event => event.kind === "answer");
    assert.deepEqual(events, [
      { id: "lh:answer:chat_teach:msg_probe_answer", kind: "answer", at: iso(BASE_TIME + 2 * MINUTE) },
      { id: "lh:answer:chat_teach:msg_quiz_answer", kind: "answer", at: iso(BASE_TIME + 7 * MINUTE) },
      { id: "lh:answer:chat_teach:msg_code_answer", kind: "answer", at: iso(BASE_TIME + 12 * MINUTE) },
    ]);
  });

  it("counts a wrong answer and an I-don't-know exactly like a right one", () => {
    const t = BASE_TIME;
    const session = makeSession("chat_grades", [
      toolResultMsg("msg_right", t, "c1", "quiz", answerDetails("quiz", "quiz", t, { correct: true })),
      toolResultMsg("msg_wrong", t + MINUTE, "c2", "quiz", answerDetails("quiz", "quiz", t + MINUTE, { correct: false })),
      toolResultMsg("msg_unknown", t + 2 * MINUTE, "c3", "recall", answerDetails("explain", "recall", t + 2 * MINUTE, { dontKnow: true, answers: [] })),
    ]);
    assert.deepEqual(deriveEvents(session).map(event => [event.kind, event.at]), [
      ["answer", iso(t)], ["answer", iso(t + MINUTE)], ["answer", iso(t + 2 * MINUTE)],
    ]);
  });

  it("falls back to the message time when answeredAt cannot be read", () => {
    const session = makeSession("chat_time", [
      toolResultMsg("msg_odd", BASE_TIME + 5 * MINUTE, "c1", "quiz", { ...answerDetails("quiz", "quiz", BASE_TIME), answeredAt: "yesterday-ish" }),
    ]);
    assert.deepEqual(deriveEvents(session), [{ id: "lh:answer:chat_time:msg_odd", kind: "answer", at: iso(BASE_TIME + 5 * MINUTE) }]);
  });

  it("counts each concluded practice problem at the conclude result, not dismissed or refused ones", () => {
    const events = deriveEvents(practiceSession()).filter(event => event.kind === "conclusion");
    assert.deepEqual(events, [
      { id: "lh:conclusion:chat_practice:msg_c1_ack", kind: "conclusion", at: iso(BASE_TIME + HOUR + 6 * MINUTE + 500) },
    ]);
  });

  it("counts the learner's own messages and markers, not the host's scaffolding", () => {
    const teaching = deriveEvents(teachingSession()).filter(event => event.kind === "message");
    assert.deepEqual(teaching, [
      { id: "lh:message:chat_teach:msg_goal", kind: "message", at: iso(BASE_TIME) },
      { id: "lh:message:chat_teach:msg_follow_up", kind: "message", at: iso(BASE_TIME + 15 * MINUTE) },
    ]);
    const practice = deriveEvents(practiceSession()).filter(event => event.kind === "message");
    assert.deepEqual(practice.map(event => event.id), [
      "lh:message:chat_practice:msg_start",
      "lh:message:chat_practice:msg_thinking",
      "lh:message:chat_practice:msg_submission",
      "lh:message:chat_practice:msg_next",
    ]);
    assert.equal(practice[1]?.at, iso(BASE_TIME + HOUR + 3 * MINUTE));
  });

  it("carries nothing but id, kind and time", () => {
    const events = [...deriveEvents(teachingSession()), ...deriveEvents(practiceSession())];
    assert.equal(events.length, 10);
    for (const event of events) {
      assert.deepEqual(Object.keys(event).sort(), ["at", "id", "kind"]);
      assert.match(event.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    const serialized = JSON.stringify(events);
    assert.equal(serialized.includes(SECRET), false);
    assert.equal(/correct|confidence|outcome|solved|verdict/i.test(serialized), false);
  });

  it("skips messages without an id or a usable time and survives odd records", () => {
    const session = makeSession("chat_odd", [
      { role: "user", content: "no id", timestamp: BASE_TIME } as unknown as SessionMessage,
      { id: "msg_no_time", role: "user", content: "no time" } as unknown as SessionMessage,
      null as unknown as SessionMessage,
      userMsg("msg_ok", BASE_TIME),
      userMsg("msg_ok", BASE_TIME + MINUTE),
    ]);
    assert.deepEqual(deriveEvents(session), [{ id: "lh:message:chat_odd:msg_ok", kind: "message", at: iso(BASE_TIME) }]);
    assert.deepEqual(deriveEvents({ id: "chat_empty" } as unknown as ChatRecord), []);
  });
});

describe("Stable event ids", () => {
  it("are the same every time the same record is read", () => {
    const first = deriveEvents(teachingSession()).map(event => event.id);
    const again = deriveEvents(JSON.parse(JSON.stringify(teachingSession())) as ChatRecord).map(event => event.id);
    assert.deepEqual(again, first);
    assert.equal(new Set(first).size, first.length);
  });

  it("differ by session, message and kind", () => {
    const ids = new Set([
      eventId("answer", "chat_a", "msg_1"),
      eventId("message", "chat_a", "msg_1"),
      eventId("conclusion", "chat_a", "msg_1"),
      eventId("answer", "chat_b", "msg_1"),
      eventId("answer", "chat_a", "msg_2"),
    ]);
    assert.equal(ids.size, 5);
    assert.equal(eventId("answer", "chat_mvvf3o2p_d5401f77", "msg_mvvn1qgz_eb7a92f6"), "lh:answer:chat_mvvf3o2p_d5401f77:msg_mvvn1qgz_eb7a92f6");
  });

  it("stay within 128 characters for long or unusual ids, deterministically", () => {
    const long = eventId("conclusion", "chat_long", "m".repeat(400));
    assert.match(long, /^lh:conclusion:[0-9a-f]{64}$/);
    assert.ok(long.length <= MAX_EVENT_ID_LENGTH);
    assert.equal(eventId("conclusion", "chat_long", "m".repeat(400)), long);
    assert.notEqual(eventId("conclusion", "chat_long", "m".repeat(401)), long);

    const odd = eventId("message", "chat_odd", "steer id/with spaces");
    assert.match(odd, /^lh:message:[0-9a-f]{64}$/);
    // A separator inside an id must not let two different pairs share one event id.
    assert.notEqual(eventId("message", "chat:a", "b"), eventId("message", "chat", "a:b"));
    // Exactly at the limit the readable form is kept; one more character switches to the digest.
    assert.equal(eventId("message", "c".repeat(60), "m".repeat(56)), `lh:message:${"c".repeat(60)}:${"m".repeat(56)}`);
    assert.equal(eventId("message", "c".repeat(60), "m".repeat(56)).length, MAX_EVENT_ID_LENGTH);
    assert.match(eventId("message", "c".repeat(60), "m".repeat(57)), /^lh:message:[0-9a-f]{64}$/);
  });
});

describe("Sending and bookkeeping", () => {
  it("posts the session's events once, with the planner's headers and body", async () => {
    const h = createHarness([teachingSession()]);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_teach");

      assert.equal(calls.length, 1);
      const call = calls[0]!;
      assert.equal(call.url, "https://planner.test/evidence/learning");
      assert.equal(call.method, "POST");
      assert.deepEqual(call.headers, {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        "x-time-zone": "Europe/Berlin",
      });
      assert.deepEqual(Object.keys(call.body), ["events"]);
      assert.deepEqual(call.body.events, deriveEvents(teachingSession()));
      for (const event of call.body.events) assert.deepEqual(Object.keys(event).sort(), ["at", "id", "kind"]);
      assert.equal(call.rawBody.includes(SECRET), false);

      const state = h.state();
      assert.deepEqual(state.pending, []);
      assert.deepEqual(Object.keys(state.accepted).sort(), deriveEvents(teachingSession()).map(event => event.id).sort());

      // Settling again, also after a restart, sends nothing twice.
      await pusher.settle("chat_teach");
      await h.pusher(fetch).settle("chat_teach");
      await h.pusher(fetch).flush();
      assert.equal(calls.length, 1);
      assert.deepEqual(h.logs, []);
    } finally { h.cleanup(); }
  });

  it("sends only what a later turn added", async () => {
    const h = createHarness([teachingSession()]);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_teach");

      const session = teachingSession();
      session.messages.push(
        assistantMsg("msg_a9", BASE_TIME + 20 * MINUTE, [toolCall("call_quiz_9", "quiz", { question: SECRET })]),
        toolResultMsg("msg_quiz_9", BASE_TIME + 21 * MINUTE, "call_quiz_9", "quiz", answerDetails("quiz", "quiz", BASE_TIME + 21 * MINUTE)),
      );
      h.sessions.set(session.id, session);
      await pusher.settle("chat_teach");

      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1]!.body.events, [{ id: "lh:answer:chat_teach:msg_quiz_9", kind: "answer", at: iso(BASE_TIME + 21 * MINUTE) }]);
    } finally { h.cleanup(); }
  });

  it("keeps events pending while the planner is unreachable and retries after a restart", async () => {
    const h = createHarness([practiceSession()]);
    try {
      const down = fakeFetch(unreachable);
      await h.pusher(down.fetch).settle("chat_practice");

      const expected = deriveEvents(practiceSession());
      assert.equal(down.calls.length, 1);
      assert.deepEqual(h.state().pending, expected);
      assert.deepEqual(h.state().accepted, {});
      assert.deepEqual(h.logs, ["Planner unreachable (ECONNREFUSED); 5 events stay pending."]);
      assert.ok(fs.existsSync(path.join(h.dataDirectory, STATE_FILENAME)));

      // The next start finds them on disk; no turn has to settle first.
      const up = fakeFetch(acceptedResponse);
      await h.pusher(up.fetch).flush();
      assert.deepEqual(up.calls.map(call => call.body.events), [expected]);
      assert.deepEqual(h.state().pending, []);
      assert.equal(Object.keys(h.state().accepted).length, 5);
    } finally { h.cleanup(); }
  });

  it("retries on the next settled turn after another failure status", async () => {
    const h = createHarness([practiceSession()]);
    try {
      const { calls, fetch } = fakeFetch((_call, index) => index === 0 ? statusResponse(500) : acceptedResponse());
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_practice");
      assert.equal(h.state().pending.length, 5);
      assert.deepEqual(h.logs, ["Planner answered 500; 5 events stay pending."]);

      await pusher.settle("chat_practice");
      assert.equal(calls.length, 2);
      assert.deepEqual(sentIds(calls.slice(1)), deriveEvents(practiceSession()).map(event => event.id));
      assert.deepEqual(h.state().pending, []);
    } finally { h.cleanup(); }
  });

  it("drops events the planner cannot read (400) and never sends them again", async () => {
    const h = createHarness([practiceSession()]);
    try {
      const { calls, fetch } = fakeFetch(() => statusResponse(400));
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_practice");

      assert.equal(calls.length, 1);
      assert.deepEqual(h.state().pending, []);
      assert.deepEqual(h.state().accepted, {});
      assert.equal(Object.keys(h.state().rejected).length, 5);
      assert.deepEqual(h.logs, ["Planner could not read 5 events (400); dropped."]);

      // The same session settles again and the server restarts: still dropped.
      await pusher.settle("chat_practice");
      await h.pusher(fetch).settle("chat_practice");
      await h.pusher(fetch).flush();
      assert.equal(calls.length, 1);
    } finally { h.cleanup(); }
  });

  it("keeps events pending on a wrong token (401), logs once, and sends them when it works", async () => {
    const h = createHarness([practiceSession()]);
    try {
      let working = false;
      const { calls, fetch } = fakeFetch(() => working ? acceptedResponse() : statusResponse(401));
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_practice");
      await pusher.settle("chat_practice");
      await pusher.flush();

      assert.equal(calls.length, 3);
      assert.equal(h.state().pending.length, 5);
      assert.deepEqual(h.logs, [`Planner refused the token (401); events stay pending until ${TOKEN_VARIABLE} is corrected.`]);

      working = true;
      await pusher.flush();
      assert.equal(calls.length, 4);
      assert.deepEqual(h.state().pending, []);
      assert.equal(Object.keys(h.state().accepted).length, 5);
      assert.equal(h.logs.length, 1);
      assert.equal(h.logs.join("\n").includes(TOKEN), false);
    } finally { h.cleanup(); }
  });

  it("keeps events pending while the planner has no token configured (503), logging once", async () => {
    const h = createHarness([practiceSession()]);
    try {
      const { calls, fetch } = fakeFetch(() => statusResponse(503));
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_practice");
      await pusher.settle("chat_practice");

      assert.equal(calls.length, 2);
      assert.equal(h.state().pending.length, 5);
      assert.deepEqual(h.logs, ["Planner has no evidence token configured (503); events stay pending."]);
    } finally { h.cleanup(); }
  });

  it("never sends events older than 48 hours and drops pending ones that age out", async () => {
    const session = makeSession("chat_old", [
      userMsg("msg_ancient", BASE_TIME - 49 * HOUR),
      userMsg("msg_recent", BASE_TIME - 47 * HOUR),
    ]);
    const h = createHarness([session], BASE_TIME);
    try {
      const down = fakeFetch(unreachable);
      await h.pusher(down.fetch).settle("chat_old");
      assert.deepEqual(down.calls[0]!.body.events.map(event => event.id), ["lh:message:chat_old:msg_recent"]);
      assert.deepEqual(h.state().pending.map(event => event.id), ["lh:message:chat_old:msg_recent"]);

      // Two hours later the planner is back, but the event is past its day.
      h.clock.now = BASE_TIME + 2 * HOUR;
      const up = fakeFetch(acceptedResponse);
      await h.pusher(up.fetch).flush();
      await h.pusher(up.fetch).settle("chat_old");
      assert.equal(up.calls.length, 0);
      assert.deepEqual(h.state().pending, []);
    } finally { h.cleanup(); }
  });

  it("forgets accepted ids once they are older than 48 hours", async () => {
    const h = createHarness([teachingSession()]);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      await h.pusher(fetch).settle("chat_teach");
      assert.equal(Object.keys(h.state().accepted).length, 5);

      h.clock.now = BASE_TIME + 49 * HOUR;
      h.sessions.set("chat_later", makeSession("chat_later", [userMsg("msg_later", BASE_TIME + 49 * HOUR - MINUTE)]));
      await h.pusher(fetch).settle("chat_later");
      await h.pusher(fetch).settle("chat_teach");

      assert.equal(calls.length, 2);
      assert.deepEqual(Object.keys(h.state().accepted), ["lh:message:chat_later:msg_later"]);
    } finally { h.cleanup(); }
  });

  it("splits more than 500 events over several requests", async () => {
    const messages = Array.from({ length: 1201 }, (_unused, index) => userMsg(`msg_${index}`, BASE_TIME + index * 1_000));
    const h = createHarness([makeSession("chat_big", messages)]);
    try {
      const { calls, fetch } = fakeFetch((_call, index) => index === 1 ? statusResponse(502) : acceptedResponse());
      const pusher = h.pusher(fetch);
      await pusher.settle("chat_big");

      // The second request failed: the first 500 are settled, the rest wait.
      assert.deepEqual(calls.map(call => call.body.events.length), [500, 500]);
      assert.equal(Object.keys(h.state().accepted).length, 500);
      assert.equal(h.state().pending.length, 701);

      await pusher.flush();
      assert.deepEqual(calls.map(call => call.body.events.length), [500, 500, 500, 201]);
      assert.equal(new Set(sentIds([calls[0]!, calls[2]!, calls[3]!])).size, 1201);
      assert.deepEqual(h.state().pending, []);
    } finally { h.cleanup(); }
  });

  it("sends only id, kind and time even when the saved bookkeeping holds more", async () => {
    const h = createHarness([]);
    try {
      fs.writeFileSync(path.join(h.dataDirectory, STATE_FILENAME), JSON.stringify({
        version: 1,
        pending: [{ id: "lh:answer:chat_x:msg_1", kind: "answer", at: iso(BASE_TIME), text: SECRET, correct: true }],
        accepted: {},
        rejected: {},
      }));
      const { calls, fetch } = fakeFetch(acceptedResponse);
      await h.pusher(fetch).flush();
      assert.deepEqual(calls[0]!.body.events, [{ id: "lh:answer:chat_x:msg_1", kind: "answer", at: iso(BASE_TIME) }]);
    } finally { h.cleanup(); }
  });

  it("does nothing at all without configuration", async () => {
    const h = createHarness([teachingSession()]);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const pusher = h.pusher(fetch, null);
      await pusher.settle("chat_teach");
      await pusher.flush();
      assert.equal(calls.length, 0);
      assert.deepEqual(fs.readdirSync(h.dataDirectory), []);
      assert.deepEqual(h.logs, []);
    } finally { h.cleanup(); }
  });

  it("never rejects: an unknown session or a failing store is one log line", async () => {
    const h = createHarness([]);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      await h.pusher(fetch).settle("chat_missing");
      assert.equal(calls.length, 0);

      const broken = createEvidencePusher({
        dataDirectory: h.dataDirectory,
        getSession: () => { throw new Error(`Invalid session id (${TOKEN})`); },
        config: () => CONFIG,
        fetch,
        log: line => { h.logs.push(line); },
      });
      await broken.settle("../etc");
      assert.deepEqual(h.logs, ["Could not push evidence: Invalid session id ([token])"]);
    } finally { h.cleanup(); }
  });

  it("records throttled activity events at most once per minute, including across restarts", async () => {
    const h = createHarness([], BASE_TIME + 10 * MINUTE);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const pusher = h.pusher(fetch);

      await pusher.activity("chat_teach");
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0]!.body.events, [
        { id: `lh:activity:chat_teach:${BASE_TIME + 10 * MINUTE}`, kind: "activity", at: iso(BASE_TIME + 10 * MINUTE) },
      ]);

      // Within 60 seconds: throttled, no request sent.
      h.clock.now = BASE_TIME + 10 * MINUTE + 59_999;
      await pusher.activity("chat_teach");
      await h.pusher(fetch).activity("chat_teach");
      assert.equal(calls.length, 1);

      // At 60 seconds: accepted again.
      h.clock.now = BASE_TIME + 11 * MINUTE;
      await h.pusher(fetch).activity("chat_teach");
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1]!.body.events, [
        { id: `lh:activity:chat_teach:${BASE_TIME + 11 * MINUTE}`, kind: "activity", at: iso(BASE_TIME + 11 * MINUTE) },
      ]);
    } finally { h.cleanup(); }
  });

  it("keeps activity events pending while unreachable and respects throttling across pending events", async () => {
    const h = createHarness([], BASE_TIME + 10 * MINUTE);
    try {
      const down = fakeFetch(unreachable);
      const pusher = h.pusher(down.fetch);
      await pusher.activity("chat_teach");
      assert.equal(h.state().pending.length, 1);
      assert.equal(down.calls.length, 1);

      // Throttled within 60 seconds: no extra pending event or request.
      h.clock.now = BASE_TIME + 10 * MINUTE + 30_000;
      await pusher.activity("chat_teach");
      assert.equal(h.state().pending.length, 1);
      assert.equal(down.calls.length, 1);

      // After 60 seconds when planner comes back: both activity events are sent.
      h.clock.now = BASE_TIME + 11 * MINUTE + 5_000;
      const up = fakeFetch(acceptedResponse);
      await h.pusher(up.fetch).activity("chat_teach");
      assert.equal(up.calls.length, 1);
      assert.equal(up.calls[0]!.body.events.length, 2);
      assert.deepEqual(up.calls[0]!.body.events.map(e => e.kind), ["activity", "activity"]);
      assert.deepEqual(h.state().pending, []);
    } finally { h.cleanup(); }
  });

  it("reads a damaged bookkeeping file as empty and refuses a newer format", () => {
    const h = createHarness([]);
    try {
      const file = path.join(h.dataDirectory, STATE_FILENAME);
      fs.writeFileSync(file, "{ not json");
      assert.deepEqual(readState(h.dataDirectory), { version: 1, pending: [], accepted: {}, rejected: {} });

      writeState(h.dataDirectory, { version: 1, pending: [{ id: "lh:message:c:m", kind: "message", at: iso(BASE_TIME) }], accepted: { a: iso(BASE_TIME) }, rejected: {} });
      assert.deepEqual(readState(h.dataDirectory).pending, [{ id: "lh:message:c:m", kind: "message", at: iso(BASE_TIME) }]);
      assert.deepEqual(readState(h.dataDirectory).accepted, { a: iso(BASE_TIME) });

      fs.writeFileSync(file, JSON.stringify({ version: 2, pending: [] }));
      assert.throws(() => readState(h.dataDirectory), UnsupportedFormatVersionError);
    } finally { h.cleanup(); }
  });
});

describe("Configuration", () => {
  it("needs both values and stays silent when neither is set", () => {
    assert.deepEqual(readPlannerConfig({}), { config: null, problem: null });
    assert.deepEqual(readPlannerConfig({ [URL_VARIABLE]: "  ", [TOKEN_VARIABLE]: "" }), { config: null, problem: null });
    assert.deepEqual(readPlannerConfig({ [URL_VARIABLE]: " https://planner.test/api// ", [TOKEN_VARIABLE]: ` ${TOKEN} ` }), {
      config: { url: "https://planner.test/api", token: TOKEN }, problem: null,
    });
  });

  it("names a half-finished setup without revealing the token", () => {
    const onlyToken = readPlannerConfig({ [TOKEN_VARIABLE]: TOKEN });
    const onlyUrl = readPlannerConfig({ [URL_VARIABLE]: "https://planner.test" });
    const badUrl = readPlannerConfig({ [URL_VARIABLE]: "planner.test", [TOKEN_VARIABLE]: TOKEN });
    for (const read of [onlyToken, onlyUrl, badUrl]) {
      assert.equal(read.config, null);
      assert.equal(typeof read.problem, "string");
      assert.equal(read.problem!.includes(TOKEN), false);
    }
    assert.match(badUrl.problem!, /not an http\(s\) URL/);
  });
});

describe("Backend activation", () => {
  function createContext(sessions: ChatRecord[]) {
    const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-planner-evidence-test-"));
    const controller = new AbortController();
    const listeners = new Set<(event: ServerEvent) => void>();
    const byId = new Map(sessions.map(session => [session.id, session]));
    const ctx = {
      manifest: { apiVersion: 1, id: "planner-evidence", name: "Planner Evidence", version: "0.1.0", minAppVersion: "0.4.1", backend: "backend.cjs" },
      directory: dataDirectory,
      dataDirectory,
      signal: controller.signal,
      cleanup: () => {},
      learning: { directory: dataDirectory, listSessions: () => [], getSession: (id: string) => byId.get(id) ?? null },
      events: {
        on(listener: (event: ServerEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        emit() {},
      },
    } as unknown as PluginBackendContext;
    return {
      ctx,
      dataDirectory,
      listeners,
      emit(event: ServerEvent) { for (const listener of [...listeners]) listener(event); },
      cleanup() { controller.abort(); fs.rmSync(dataDirectory, { recursive: true, force: true }); },
    };
  }
  const env = { [URL_VARIABLE]: "https://planner.test/", [TOKEN_VARIABLE]: TOKEN };

  it("pushes after turn-settled without holding up the emitter", async () => {
    const c = createContext([teachingSession()]);
    try {
      const logs: string[] = [];
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const backend = start(c.ctx, { env, fetch, log: line => { logs.push(line); }, now: () => BASE_TIME + HOUR });
      await backend.idle();
      assert.equal(calls.length, 0);

      c.emit({ type: "turn-started", chatId: "chat_teach" });
      c.emit({ type: "record-changed", chatId: "chat_teach" });
      c.emit({ type: "jobs-changed", chatId: "chat_teach" });
      await backend.idle();
      assert.equal(calls.length, 0);

      c.emit({ type: "turn-settled", chatId: "chat_teach" });
      // The listener has returned and nothing was read or sent yet.
      assert.equal(calls.length, 0);
      assert.deepEqual(fs.readdirSync(c.dataDirectory), []);
      await backend.idle();

      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.url, "https://planner.test/evidence/learning");
      assert.equal(calls[0]!.body.events.length, 5);
      assert.deepEqual(logs, []);

      backend.dispose();
      assert.equal(c.listeners.size, 0);
    } finally { c.cleanup(); }
  });

  it("pushes throttled activity events on notebook-changed without holding up the emitter", async () => {
    const c = createContext([]);
    try {
      const logs: string[] = [];
      let clock = BASE_TIME + HOUR;
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const backend = start(c.ctx, { env, fetch, log: line => { logs.push(line); }, now: () => clock });
      await backend.idle();

      c.emit({ type: "notebook-changed", chatId: "chat_teach" });
      assert.equal(calls.length, 0);
      await backend.idle();
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0]!.body.events, [
        { id: `lh:activity:chat_teach:${BASE_TIME + HOUR}`, kind: "activity", at: iso(BASE_TIME + HOUR) },
      ]);

      // Rapid follow-up save within one minute is throttled.
      clock += 20_000;
      c.emit({ type: "notebook-changed", chatId: "chat_teach" });
      await backend.idle();
      assert.equal(calls.length, 1);

      // After one minute, the next save sends another activity event.
      clock += 45_000;
      c.emit({ type: "notebook-changed", chatId: "chat_teach" });
      await backend.idle();
      assert.equal(calls.length, 2);
      assert.equal(calls[1]!.body.events[0]?.kind, "activity");
      assert.deepEqual(logs, []);

      backend.dispose();
    } finally { c.cleanup(); }
  });

  it("retries pending events when it starts", async () => {
    const c = createContext([teachingSession()]);
    try {
      const down = fakeFetch(unreachable);
      const first = start(c.ctx, { env, fetch: down.fetch, log: () => {}, now: () => BASE_TIME + HOUR });
      c.emit({ type: "turn-settled", chatId: "chat_teach" });
      await first.idle();
      first.dispose();
      assert.equal(readState(c.dataDirectory).pending.length, 5);

      const up = fakeFetch(acceptedResponse);
      const second = start(c.ctx, { env, fetch: up.fetch, log: () => {}, now: () => BASE_TIME + HOUR });
      await second.idle();
      assert.equal(up.calls.length, 1);
      assert.equal(up.calls[0]!.body.events.length, 5);
      assert.deepEqual(readState(c.dataDirectory).pending, []);
      second.dispose();
    } finally { c.cleanup(); }
  });

  it("does nothing, quietly, without configuration", async () => {
    const c = createContext([teachingSession()]);
    try {
      const logs: string[] = [];
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const backend = start(c.ctx, { env: {}, fetch, log: line => { logs.push(line); } });
      c.emit({ type: "turn-settled", chatId: "chat_teach" });
      await backend.idle();
      assert.equal(calls.length, 0);
      assert.deepEqual(fs.readdirSync(c.dataDirectory), []);
      assert.deepEqual(logs, []);
      backend.dispose();
    } finally { c.cleanup(); }
  });

  it("says once at startup when only one of the two values is set", async () => {
    const c = createContext([teachingSession()]);
    try {
      const logs: string[] = [];
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const backend = start(c.ctx, { env: { [URL_VARIABLE]: "https://planner.test" }, fetch, log: line => { logs.push(line); } });
      c.emit({ type: "turn-settled", chatId: "chat_teach" });
      c.emit({ type: "turn-settled", chatId: "chat_teach" });
      await backend.idle();
      assert.equal(calls.length, 0);
      assert.deepEqual(logs, [`${URL_VARIABLE} is set but ${TOKEN_VARIABLE} is not; nothing is sent.`]);
      backend.dispose();
    } finally { c.cleanup(); }
  });

  it("stops pushing once it is disposed", async () => {
    const c = createContext([teachingSession()]);
    try {
      const { calls, fetch } = fakeFetch(acceptedResponse);
      const backend = start(c.ctx, { env, fetch, log: () => {}, now: () => BASE_TIME + HOUR });
      c.emit({ type: "turn-settled", chatId: "chat_teach" });
      backend.dispose();
      await backend.idle();
      assert.equal(calls.length, 0);
    } finally { c.cleanup(); }
  });
});
