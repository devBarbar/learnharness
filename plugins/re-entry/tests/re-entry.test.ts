import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import type {
  ChatRecord,
  GraphChain,
  GraphNode,
  GraphSnapshot,
  PluginBackendContext,
  PluginLearningData,
  PluginNotification,
  PluginToolContext,
  PluginTools,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import {
  PROBER_INSTRUCTIONS,
  TEACHER_INSTRUCTIONS,
  type RecallRecord,
} from "../src/contract.ts";
import {
  currentPlanNodeOf,
  detectGap,
  isFragileInSession,
} from "../src/logic.ts";
import {
  RECALL_LOG_FILENAME,
  SETTINGS_FILENAME,
  STATE_FILENAME,
  UnsupportedFormatVersionError,
  appendRecallRecord,
  readRecallLog,
  readSettings,
  readState,
  saveSettings,
  writeState,
} from "../src/storage.ts";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const BASE_TIME = Date.parse("2026-10-01T12:00:00.000Z");

type SessionMessage = ChatRecord["messages"][number];

function userMsg(id: string, text: string, timestamp: number): SessionMessage {
  return { id, role: "user", content: text, timestamp } as SessionMessage;
}

function assistantMsg(
  id: string,
  content: Array<Record<string, unknown>>,
  timestamp: number,
  extra: Record<string, unknown> = {},
): SessionMessage {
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

function toolResultMsg(
  id: string,
  toolCallId: string,
  toolName: string,
  details: unknown,
  timestamp: number,
  isError = false,
): SessionMessage {
  return {
    id,
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text: JSON.stringify(details ?? {}) }],
    details,
    isError,
    timestamp,
  } as unknown as SessionMessage;
}

function makeNode(id: string, name: string, statement: string, provenance: Array<{ chatId: string; messageId: string }> = []): GraphNode {
  return {
    id,
    name,
    statement,
    aliases: [],
    createdAt: new Date(BASE_TIME).toISOString(),
    provenance,
  };
}

function makeChain(
  id: string,
  premises: string[],
  conclusion: string,
  provenance: Array<{ chatId: string; messageId: string }>,
  createdAt = new Date(BASE_TIME).toISOString(),
): GraphChain {
  return { id, premises, conclusion, provenance, createdAt };
}

function makeGraph(
  propositions: GraphNode[],
  chains: GraphChain[],
  sessions: Record<string, string> = {},
  fileSources: Record<string, string> = {},
): GraphSnapshot {
  return {
    nodes: propositions,
    propositions,
    edges: [],
    logicalEdges: [],
    impLinks: [],
    chains,
    sessions,
    fileSources,
    nodeSessions: {},
    clusters: [],
  };
}

function makeSession(
  id: string,
  messages: SessionMessage[],
  opts: Partial<Pick<ChatRecord, "title" | "kind" | "tree">> = {},
): ChatRecord {
  return {
    id,
    title: opts.title ?? `Session ${id}`,
    createdAt: new Date(BASE_TIME).toISOString(),
    updatedAt: new Date(BASE_TIME).toISOString(),
    messages,
    ...(opts.kind ? { kind: opts.kind } : {}),
    ...(opts.tree ? { tree: opts.tree } : {}),
  };
}

interface TestHarness {
  dataDirectory: string;
  instructions: Array<{ agents: string[]; text: string }>;
  toolFactories: PluginTools[];
  handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
  emitted: Array<{ topic: string; data?: unknown }>;
  sessions: Map<string, ChatRecord>;
  graph: GraphSnapshot;
  toolsFor: (chatId: string, agent: PluginToolContext["agent"]) => ReturnType<PluginTools["create"]>;
  cleanup: () => void;
}

function createHarness(initialSessions: ChatRecord[], initialGraph: GraphSnapshot): TestHarness {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-reentry-test-"));
  const controller = new AbortController();
  const instructions: Array<{ agents: string[]; text: string }> = [];
  const toolFactories: PluginTools[] = [];
  const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
  const emitted: Array<{ topic: string; data?: unknown }> = [];
  const sessions = new Map(initialSessions.map(s => [s.id, s]));
  let graph = initialGraph;

  const learning: PluginLearningData = {
    directory: dataDirectory,
    listSessions: () => [...sessions.values()].map(s => ({
      id: s.id,
      title: s.title,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      kind: s.kind ?? "teach",
      messageCount: s.messages.length,
      phase: "teach",
      pendingQuestion: false,
      pendingProblem: false,
      busy: false,
      compacting: false,
    })),
    getSession: id => sessions.get(id) ?? null,
    graph: () => graph,
    readGraphFile: () => { throw new Error("Not used in test"); },
  };

  const ctx = {
    manifest: { apiVersion: 1, id: "re-entry", name: "Re-entry", version: "0.1.0", minAppVersion: "0.4.1", main: "main.js", backend: "backend.cjs", styles: "styles.css" },
    directory: dataDirectory,
    dataDirectory,
    signal: controller.signal,
    cleanup: () => {},
    learning,
    inference: {} as PluginBackendContext["inference"],
    agents: {} as PluginBackendContext["agents"],
    workers: {} as PluginBackendContext["workers"],
    createBackgroundTool: () => { throw new Error("Not used"); },
    registerInstructions(contribution: { agents: string[]; text: string }) {
      instructions.push(contribution);
      return () => {};
    },
    registerTools(contribution: PluginTools) {
      toolFactories.push(contribution);
      return () => {};
    },
    registerQuestionType: () => () => {},
    registerProblemType: () => () => {},
    handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
      handlers.set(name, handler);
      return () => { handlers.delete(name); };
    },
    events: {
      on: () => () => {},
      emit(topic: string, data?: unknown) {
        emitted.push({ topic, data } as Pick<PluginNotification, "topic" | "data">);
      },
    },
  } as unknown as PluginBackendContext;

  const dispose = activateBackend(ctx);

  const harness: TestHarness = {
    dataDirectory,
    instructions,
    toolFactories,
    handlers,
    emitted,
    sessions,
    get graph() { return graph; },
    set graph(next: GraphSnapshot) { graph = next; },
    toolsFor(chatId, agent) {
      const turn: PluginToolContext = Object.freeze({ chatId, agent });
      return toolFactories
        .filter(factory => factory.agents.includes(agent))
        .flatMap(factory => factory.create(turn));
    },
    cleanup() {
      dispose();
      controller.abort();
      fs.rmSync(dataDirectory, { recursive: true, force: true });
    },
  };
  return harness;
}

describe("Re-entry instructions and settings", () => {
  it("registers verbatim teacher and prober instructions", () => {
    const h = createHarness([], makeGraph([], []));
    try {
      const teacher = h.instructions.find(i => i.agents.includes("teacher"));
      const prober = h.instructions.find(i => i.agents.includes("prober"));
      assert.equal(teacher?.text, TEACHER_INSTRUCTIONS);
      assert.equal(prober?.text, PROBER_INSTRUCTIONS);
    } finally {
      h.cleanup();
    }
  });

  it("defaults gap length to 24h and validates 12/24/48/72 updates", async () => {
    const h = createHarness([], makeGraph([], []));
    try {
      const initial = await h.handlers.get("get-settings")!(undefined) as { gapHours: number; revision: number };
      assert.deepEqual(initial, { gapHours: 24, revision: 0 });

      for (const hours of [12, 48, 72, 24] as const) {
        const updated = await h.handlers.get("set-gap-hours")!({ gapHours: hours }) as { gapHours: number; revision: number };
        assert.equal(updated.gapHours, hours);
      }
      assert.equal(h.emitted.filter(e => e.topic === "settings-changed").length, 4);

      assert.throws(() => h.handlers.get("set-gap-hours")!({ gapHours: 6 }), /12, 24, 48, 72/);
      assert.throws(() => h.handlers.get("set-gap-hours")!({ gapHours: "24" }), /12, 24, 48, 72/);
    } finally {
      h.cleanup();
    }
  });
});

describe("Gap detection and persistence", () => {
  it("detects a gap on a user message or answered-question tool result, ignores practice, and persists offer until called", async () => {
    const s1 = makeSession("chat_1", [
      assistantMsg("m1", [{ type: "text", text: "We proved A." }], BASE_TIME),
      userMsg("m2", "I'm back", BASE_TIME + 23 * HOUR),
    ]);
    const h = createHarness([s1], makeGraph([], []));
    try {
      // 23h < 24h default -> no reentry_brief
      assert.deepEqual(h.toolsFor("chat_1", "teacher").map(t => t.name), []);

      // 25h >= 24h with an answered-question toolResult as newest input -> offers reentry_brief
      s1.messages = [
        assistantMsg("m1", [toolCall("q1", "ask_user_question", { question: "Ready?" })], BASE_TIME),
        toolResultMsg("m2", "q1", "ask_user_question", {
          kind: "ask", questionText: "Ready?", dontKnow: false, answers: [], text: "Yes!", answeredAt: new Date(BASE_TIME + 25 * HOUR).toISOString(),
        }, BASE_TIME + 25 * HOUR),
      ];
      assert.deepEqual(h.toolsFor("chat_1", "teacher").map(t => t.name), ["reentry_brief"]);

      // Teacher replies without calling reentry_brief; learner replies 1 minute later.
      // Offer MUST persist across turns until reentry_brief is called!
      s1.messages.push(
        assistantMsg("m3", [{ type: "text", text: "Welcome back." }], BASE_TIME + 25 * HOUR + 10_000, { stopReason: "stop" }),
        userMsg("m4", "Let's go on", BASE_TIME + 25 * HOUR + 60_000),
      );
      const offered = h.toolsFor("chat_1", "teacher");
      assert.deepEqual(offered.map(t => t.name), ["reentry_brief"]);

      // Calling reentry_brief marks the gap handled.
      const briefTool = offered[0]!;
      const briefResult = await briefTool.execute("call_brief_1", {}, new AbortController().signal);
      assert.equal((briefResult.details as { awayHours: number }).awayHours, 25);
      assert.deepEqual((briefResult.details as { items: unknown[] }).items, []);

      // Subsequent turn does NOT re-offer reentry_brief.
      assert.deepEqual(h.toolsFor("chat_1", "teacher").map(t => t.name), []);

      // Practice session with a 48h gap NEVER gets reentry_brief.
      const practice = makeSession("chat_practice", [
        assistantMsg("p1", [{ type: "text", text: "Problem" }], BASE_TIME),
        userMsg("p2", "Next", BASE_TIME + 48 * HOUR),
      ], { kind: "practice" });
      h.sessions.set("chat_practice", practice);
      assert.deepEqual(h.toolsFor("chat_practice", "teacher").map(t => t.name), []);
    } finally {
      h.cleanup();
    }
  });

  it("does not treat a dismissed question as an answered-question input", () => {
    const messages = [
      assistantMsg("m1", [toolCall("q1", "ask_user_question", { question: "Q?" })], BASE_TIME),
      toolResultMsg("m2", "q1", "ask_user_question", {
        kind: "ask", questionText: "Q?", dontKnow: false, answers: [], dismissed: true, answeredAt: new Date(BASE_TIME + 30 * HOUR).toISOString(),
      }, BASE_TIME + 30 * HOUR),
    ];
    const result = detectGap(messages, 24, { pendingGap: null, handledGapMessageIds: [] });
    assert.equal(result.pendingGap, null);
  });

  it("detects the gap when the learner returns by typing while a question is open", () => {
    // Typing with an open question saves a dismissal stamped "now", then the message.
    const messages = [
      assistantMsg("m1", [toolCall("q1", "quiz", { question: "Q?" })], BASE_TIME),
      toolResultMsg("m2", "q1", "quiz", {
        kind: "quiz", questionText: "Q?", dontKnow: false, answers: [], dismissed: true, answeredAt: "",
      }, BASE_TIME + 7 * DAY),
      userMsg("m3", "Where were we?", BASE_TIME + 7 * DAY + 2000),
    ];
    const result = detectGap(messages, 24, { pendingGap: null, handledGapMessageIds: [] });
    assert.equal(result.newlyDetected, true);
    assert.equal(result.pendingGap?.triggerMessageId, "m3");
    assert.equal(result.pendingGap?.previousMessageId, "m1");
    assert.equal(Math.round(result.pendingGap!.gapHours), 168);
  });

  it("drops unrecorded items of an earlier re-entry when a new brief is called", async () => {
    const p = makeNode("p1", "Premise", "Because of P1.", [{ chatId: "chat_s", messageId: "m1" }]);
    const c = makeNode("c1", "Conclusion", "Therefore C1.", [{ chatId: "chat_s", messageId: "m1" }]);
    const session = makeSession("chat_s", [
      assistantMsg("m1", [{ type: "text", text: "P1, so C1." }], BASE_TIME, { stopReason: "stop" }),
      userMsg("m2", "Back", BASE_TIME + 30 * HOUR),
    ]);
    const graph = makeGraph([p, c], [makeChain("arg_1", ["p1"], "c1", [{ chatId: "chat_s", messageId: "" }])], { chat_s: "S" });
    const h = createHarness([session], graph);
    try {
      const first = await h.toolsFor("chat_s", "teacher").find(t => t.name === "reentry_brief")!.execute("b1", {}, new AbortController().signal);
      const firstId = (first.details as { items: Array<{ itemId: string }> }).items[0]!.itemId;
      session.messages.push(
        assistantMsg("m3", [{ type: "text", text: "Welcome back." }], BASE_TIME + 30 * HOUR + 1000, { stopReason: "stop" }),
        userMsg("m4", "Back again", BASE_TIME + 80 * HOUR),
      );
      const second = await h.toolsFor("chat_s", "teacher").find(t => t.name === "reentry_brief")!.execute("b2", {}, new AbortController().signal);
      const secondId = (second.details as { items: Array<{ itemId: string }> }).items[0]!.itemId;
      assert.notEqual(firstId, secondId);
      assert.deepEqual(readState(h.dataDirectory).sessions["chat_s"]!.openItems.map(item => item.itemId), [secondId]);
    } finally {
      h.cleanup();
    }
  });

  it("skips a torn recall.jsonl line instead of disabling the plugin", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-reentry-torn-"));
    try {
      fs.writeFileSync(path.join(dir, RECALL_LOG_FILENAME), '{"version":1,"timestamp":"2026-10-01T12:00:00.000Z","chatId":"c","agent":"teacher","trigger":"resume","gapHours":30,"itemId":"re_1","chainId":"arg_1","reference":{"conclusion":{"name":"C","statement":"C."},"premises":["P."]},"questionToolCallId":null,"answer":null,"outcome":"skipped","note":null}\n{"version":1,"timest');
      assert.equal(readRecallLog(dir).length, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("respects configured gap length (12h)", async () => {
    const s = makeSession("chat_12", [
      assistantMsg("m1", [{ type: "text", text: "Lesson" }], BASE_TIME),
      userMsg("m2", "Back after 13h", BASE_TIME + 13 * HOUR),
    ]);
    const h = createHarness([s], makeGraph([], []));
    try {
      assert.deepEqual(h.toolsFor("chat_12", "teacher"), []);
      await h.handlers.get("set-gap-hours")!({ gapHours: 12 });
      assert.deepEqual(h.toolsFor("chat_12", "teacher").map(t => t.name), ["reentry_brief"]);
    } finally {
      h.cleanup();
    }
  });
});

describe("Chain eligibility, fragility, and ordering", () => {
  it("detects fragility from first answered quiz/probe check at or after provenance message", () => {
    // Anchor at index 0 -> first answered quiz is wrong (index 1) -> fragile even if index 2 is right.
    const wrongFirst = [
      assistantMsg("m0", [{ type: "text", text: "Explained X" }], BASE_TIME),
      toolResultMsg("m1", "qz1", "quiz", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: false, confidence: 90, answeredAt: "" }, BASE_TIME + 1000),
      toolResultMsg("m2", "qz2", "quiz", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: true, confidence: 90, answeredAt: "" }, BASE_TIME + 2000),
    ];
    assert.equal(isFragileInSession(wrongFirst, [0]), true);

    // First check confident & right -> NOT fragile even if second check is wrong.
    const rightFirst = [
      assistantMsg("m0", [{ type: "text", text: "Explained X" }], BASE_TIME),
      toolResultMsg("m1", "qz1", "quiz", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: true, confidence: 60, answeredAt: "" }, BASE_TIME + 1000),
      toolResultMsg("m2", "qz2", "quiz", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: false, confidence: 30, answeredAt: "" }, BASE_TIME + 2000),
    ];
    assert.equal(isFragileInSession(rightFirst, [0]), false);

    // Confidence 59 (< 60) -> fragile.
    const lowConf = [
      assistantMsg("m0", [{ type: "text", text: "Explained X" }], BASE_TIME),
      toolResultMsg("m1", "pr1", "probe", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: true, confidence: 59, answeredAt: "" }, BASE_TIME + 1000),
    ];
    assert.equal(isFragileInSession(lowConf, [0]), true);

    // Don't know -> fragile.
    const dk = [
      assistantMsg("m0", [{ type: "text", text: "Explained X" }], BASE_TIME),
      toolResultMsg("m1", "qz1", "quiz", { kind: "quiz", questionText: "?", dontKnow: true, answers: [], answeredAt: "" }, BASE_TIME + 1000),
    ];
    assert.equal(isFragileInSession(dk, [0]), true);

    // Dismissed quiz and predict quiz are skipped before finding the first check.
    const skippedAndPredict = [
      assistantMsg("m0", [{ type: "text", text: "Explained X" }], BASE_TIME),
      toolResultMsg("m1", "qz0", "quiz", { kind: "quiz", questionText: "?", dontKnow: true, answers: [], dismissed: true, answeredAt: "" }, BASE_TIME + 500),
      toolResultMsg("m2", "qz1", "quiz", { kind: "quiz", questionType: "predict", questionText: "?", dontKnow: false, answers: [], correct: false, confidence: 20, answeredAt: "" }, BASE_TIME + 1000),
      toolResultMsg("m3", "qz2", "quiz", { kind: "quiz", questionType: "check", questionText: "?", dontKnow: false, answers: [], correct: true, confidence: 80, answeredAt: "" }, BASE_TIME + 1500),
    ];
    assert.equal(isFragileInSession(skippedAndPredict, [0]), false);
  });

  it("orders chains across all 5 tiers, excludes post-gap and other-session chains on resume, and reports current plan node", async () => {
    const messages: SessionMessage[] = [
      assistantMsg("m0", [toolCall("q_node1", "quiz", { nodeId: "node-1" })], BASE_TIME),
      toolResultMsg("m1", "q_node1", "quiz", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: true, confidence: 90, answeredAt: "" }, BASE_TIME + 1000),
      assistantMsg("m2", [{ type: "text", text: "Chain fragile" }], BASE_TIME + 2000),
      toolResultMsg("m3", "q_frag", "quiz", { kind: "quiz", questionText: "?", dontKnow: false, answers: [], correct: false, confidence: 40, answeredAt: "" }, BASE_TIME + 3000),
      assistantMsg("m4", [toolCall("q_node2", "explain", { nodeId: "node-2" })], BASE_TIME + 4000),
      toolResultMsg("m5", "q_node2", "explain", { kind: "explain", questionText: "?", dontKnow: false, answers: [], text: "ok", answeredAt: "" }, BASE_TIME + 5000),
      // Gap happens here (+30h)
      userMsg("m6", "Back now", BASE_TIME + 30 * HOUR),
      // Post-gap message (should NOT be eligible for pre-gap resume)
      assistantMsg("m7", [{ type: "text", text: "Post-gap chain" }], BASE_TIME + 30 * HOUR + 1000, { stopReason: "stop" }),
      userMsg("m8", "Still here", BASE_TIME + 30 * HOUR + 2000),
    ];

    const session = makeSession("chat_main", messages.slice(0, 7), {
      title: "Main Lesson",
      tree: {
        version: 1,
        nodes: [
          { id: "node-1", title: "Foundations" },
          { id: "node-2", title: "Deriving the bound", summary: "Connects premise P to Q." },
        ],
        edges: [{ from: "node-1", to: "node-2" }],
      },
    });
    assert.deepEqual(currentPlanNodeOf(session), {
      id: "node-2",
      title: "Deriving the bound",
      summary: "Connects premise P to Q.",
    });

    const p1 = makeNode("p1", "Premise 1", "Premise 1 statement.");
    const cSkipped = makeNode("c_skip", "Skipped Conclusion", "Skipped statement.");
    const cMissed = makeNode("c_miss", "Missed Conclusion", "Missed statement.");
    const cFragile = makeNode("c_frag", "Fragile Conclusion", "Fragile statement.");
    const cOld = makeNode("c_old", "Old Never Asked", "Old statement.");
    const cNew = makeNode("c_new", "Newer Never Asked", "Newer statement.");
    const cHeldOld = makeNode("c_held_old", "Held Earlier", "Held earlier statement.");
    const cHeldNew = makeNode("c_held_new", "Held Later", "Held later statement.");
    const cPostGap = makeNode("c_post", "Post Gap", "Post gap statement.");
    const cOther = makeNode("c_other", "Other Session", "Other session statement.");

    const chains: GraphChain[] = [
      makeChain("arg_held_new", ["p1"], "c_held_new", [{ chatId: "chat_main", messageId: "m0" }]),
      makeChain("arg_held_old", ["p1"], "c_held_old", [{ chatId: "chat_main", messageId: "m0" }]),
      makeChain("arg_new", ["p1"], "c_new", [{ chatId: "chat_main", messageId: "m4" }]),
      makeChain("arg_old", ["p1"], "c_old", [{ chatId: "chat_main", messageId: "m0" }]),
      makeChain("arg_frag", ["p1"], "c_frag", [{ chatId: "chat_main", messageId: "m2" }]),
      makeChain("arg_miss", ["p1"], "c_miss", [{ chatId: "chat_main", messageId: "m0" }]),
      makeChain("arg_skip", ["p1"], "c_skip", [{ chatId: "chat_main", messageId: "m0" }]),
      makeChain("arg_post", ["p1"], "c_post", [{ chatId: "chat_main", messageId: "m7" }]),
      makeChain("arg_other", ["p1"], "c_other", [{ chatId: "chat_other", messageId: "o1" }]),
    ];

    const graph = makeGraph(
      [p1, cSkipped, cMissed, cFragile, cOld, cNew, cHeldOld, cHeldNew, cPostGap, cOther],
      chains,
      { chat_main: "Main Lesson", chat_other: "Other Lesson" },
    );

    const h = createHarness([session], graph);
    try {
      const seedRecord = (chainId: string, outcome: RecallRecord["outcome"], tsOffsetDays: number) => {
        appendRecallRecord(h.dataDirectory, {
          version: 1,
          timestamp: new Date(BASE_TIME + tsOffsetDays * DAY).toISOString(),
          chatId: "chat_main",
          agent: "teacher",
          trigger: "resume",
          gapHours: 24,
          itemId: `seed_${chainId}`,
          chainId,
          reference: { conclusion: { name: "X", statement: "X" }, premises: ["P"] },
          questionToolCallId: outcome === "skipped" ? null : "q_seed",
          answer: outcome === "skipped" ? null : { text: "ans", viaIpad: false, notebookAttached: false },
          outcome,
          note: null,
        });
      };

      seedRecord("arg_skip", "skipped", 2);
      seedRecord("arg_miss", "partial", 1);
      seedRecord("arg_held_old", "held", 1);
      seedRecord("arg_held_new", "held", 3);

      // Detect gap at m6, then append m7/m8 so m7 exists in transcript (post-gap)
      const tools = h.toolsFor("chat_main", "teacher");
      assert.deepEqual(tools.map(t => t.name), ["reentry_brief"]);
      session.messages.push(messages[7]!, messages[8]!);

      // Brief caps at 2: Tier 1 (arg_skip) and Tier 2 (arg_miss)
      const brief = await tools[0]!.execute("brief_1", {}, new AbortController().signal);
      const details = brief.details as {
        awayHours: number;
        whereLessonStood: { id: string; title: string } | null;
        items: Array<{ itemId: string; conclusion: { name: string; statement: string }; referencePremises: string[] }>;
      };
      assert.equal(details.awayHours, 30);
      assert.equal(details.whereLessonStood?.id, "node-2");
      assert.deepEqual(details.items.map(i => i.conclusion.name), ["Skipped Conclusion", "Missed Conclusion"]);
      assert.deepEqual(details.items[0]!.referencePremises, ["Premise 1 statement."]);

      // Now verify full 5-tier ordering via reentry_prior on a new session (cap 12):
      // Expected order: arg_skip (1), arg_miss (2), arg_frag (3), arg_old (4 oldest), arg_new (4 newer),
      //                 arg_post (4 newest), arg_other (4 fallback createdAt), arg_held_old (5 least recent), arg_held_new (5 more recent)
      // Wait: arg_other has no session loaded, so age falls back to createdAt (= BASE_TIME = m0 timestamp)
      const newSession = makeSession("chat_brand_new", [userMsg("n0", "Teach me more", BASE_TIME + 40 * HOUR)]);
      h.sessions.set("chat_brand_new", newSession);
      const proberTools = h.toolsFor("chat_brand_new", "prober");
      assert.deepEqual(proberTools.map(t => t.name), ["reentry_prior"]);

      const prior = await proberTools[0]!.execute("prior_1", {}, new AbortController().signal);
      const priorItems = (prior.details as { items: Array<{ conclusion: { name: string }; sourceSessionTitle: string; lastRecorded: unknown }> }).items;
      const names = priorItems.map(i => i.conclusion.name);

      // Verify strict tier order
      assert.equal(names[0], "Skipped Conclusion"); // Tier 1
      assert.equal(names[1], "Missed Conclusion");  // Tier 2
      assert.equal(names[2], "Fragile Conclusion"); // Tier 3 (never asked & fragile)
      // Tier 4 (never asked, oldest first): arg_old (BASE_TIME) and arg_other (createdAt=BASE_TIME) before arg_new (+4000) before arg_post (+30h+1000)
      const idxOld = names.indexOf("Old Never Asked");
      const idxNew = names.indexOf("Newer Never Asked");
      const idxPost = names.indexOf("Post Gap");
      assert.ok(idxOld > 2 && idxOld < idxNew && idxNew < idxPost, `Unexpected tier 4 order: ${names.join(", ")}`);
      // Tier 5 (held, least recently asked first): Held Earlier before Held Later
      const idxHeldOld = names.indexOf("Held Earlier");
      const idxHeldNew = names.indexOf("Held Later");
      assert.ok(idxPost < idxHeldOld && idxHeldOld < idxHeldNew, `Unexpected tier 5 order: ${names.join(", ")}`);

      // Check sourceSessionTitle and lastRecorded formatting
      assert.equal(priorItems[0]!.sourceSessionTitle, "Main Lesson");
      assert.equal((priorItems[0]!.lastRecorded as { outcome: string }).outcome, "skipped");
      assert.equal(priorItems[2]!.lastRecorded, "never asked");

      // reentry_prior is offered ONLY ONCE per session; now prober gets only reentry_record
      assert.deepEqual(h.toolsFor("chat_brand_new", "prober").map(t => t.name), ["reentry_record"]);
      // Teacher on the same session must NOT see prober's un-asked open items!
      assert.deepEqual(h.toolsFor("chat_brand_new", "teacher"), []);
    } finally {
      h.cleanup();
    }
  });

  it("excludes imported-notes sources from reentry_prior and caps the list at 12", async () => {
    const p = makeNode("p", "Premise", "P holds.");
    const notesC = makeNode("cn", "Notes Conclusion", "From notes.");
    const chains: GraphChain[] = [
      makeChain("arg_notes", ["p"], "cn", [{ chatId: "src_abc123", messageId: "" }]),
    ];
    const nodes: GraphNode[] = [p, notesC];
    for (let i = 0; i < 15; i++) {
      const cid = `c_${i}`;
      nodes.push(makeNode(cid, `Chain ${i}`, `Statement ${i}.`));
      chains.push(makeChain(`arg_${i}`, ["p"], cid, [{ chatId: "chat_prev", messageId: "" }], new Date(BASE_TIME + i * 1000).toISOString()));
    }
    const current = makeSession("chat_curr", [userMsg("u0", "Start", BASE_TIME + DAY)]);
    const prev = makeSession("chat_prev", [assistantMsg("a0", [{ type: "text", text: "Prev" }], BASE_TIME)], { title: "Previous Session" });

    // First verify notes-only graph does NOT offer reentry_prior
    const notesOnlyGraph = makeGraph([p, notesC], [chains[0]!], {}, { src_abc123: "/notes/file.md" });
    const hNotes = createHarness([current], notesOnlyGraph);
    try {
      assert.deepEqual(hNotes.toolsFor("chat_curr", "prober"), []);
    } finally {
      hNotes.cleanup();
    }

    // Now with 15 real other-session chains + 1 notes chain -> offers reentry_prior capped at 12, excluding notes chain
    const graph = makeGraph(nodes, chains, { chat_prev: "Previous Session" }, { src_abc123: "/notes/file.md" });
    const h = createHarness([current, prev], graph);
    try {
      const tools = h.toolsFor("chat_curr", "prober");
      assert.deepEqual(tools.map(t => t.name), ["reentry_prior"]);
      const result = await tools[0]!.execute("prior_cap", {}, new AbortController().signal);
      const items = (result.details as { items: Array<{ conclusion: { name: string } }> }).items;
      assert.equal(items.length, 12);
      assert.ok(items.every(item => item.conclusion.name !== "Notes Conclusion"));
    } finally {
      h.cleanup();
    }
  });
});

describe("reentry_record validation and persistence", () => {
  it("validates unknown item, missing frozen reference, pre-brief/unanswered/dismissed/reused answers, reads iPad/notebook metadata, and enforces prober limit of 2", async () => {
    const p = makeNode("p1", "Premise", "Because of P1.");
    const c1 = makeNode("c1", "Conclusion 1", "Therefore C1.");
    const c2 = makeNode("c2", "Conclusion 2", "Therefore C2.");
    const c3 = makeNode("c3", "Conclusion 3", "Therefore C3.");

    const session = makeSession("chat_t", [
      assistantMsg("m0", [toolCall("q_old", "ask_user_question", { question: "Old?" })], BASE_TIME),
      toolResultMsg("m1", "q_old", "ask_user_question", { kind: "ask", questionText: "Old?", dontKnow: false, answers: [], text: "Old ans", answeredAt: "" }, BASE_TIME + 1000),
      userMsg("m2", "Returning after 2 days", BASE_TIME + 48 * HOUR),
    ]);

    const graph = makeGraph(
      [p, c1, c2, c3],
      [
        makeChain("arg_1", ["p1"], "c1", [{ chatId: "chat_t", messageId: "m0" }]),
        makeChain("arg_2", ["p1"], "c2", [{ chatId: "chat_t", messageId: "m0" }]),
      ],
      { chat_t: "Teach Session" },
    );

    const h = createHarness([session], graph);
    try {
      const briefTool = h.toolsFor("chat_t", "teacher").find(t => t.name === "reentry_brief")!;
      const briefRes = await briefTool.execute("call_brief", {}, new AbortController().signal);
      const [item1, item2] = (briefRes.details as { items: Array<{ itemId: string }> }).items;
      assert.ok(item1 && item2);

      // Persist the brief call + result, plus various questions in transcript
      session.messages.push(
        assistantMsg("m3", [toolCall("call_brief", "reentry_brief", {})], BASE_TIME + 48 * HOUR + 1000),
        toolResultMsg("m4", "call_brief", "reentry_brief", briefRes.details, BASE_TIME + 48 * HOUR + 1001),
      );

      const recordTool = h.toolsFor("chat_t", "teacher").find(t => t.name === "reentry_record")!;
      assert.ok(recordTool);
      const signal = () => new AbortController().signal;

      // Reject unknown itemId
      await assert.rejects(() => recordTool.execute("r1", { itemId: "re_unknown", outcome: "skipped" }, signal()), /Unknown/);

      // Nothing posed since the brief: the pre-brief question q_old is never used as the answer
      await assert.rejects(() => recordTool.execute("r2", { itemId: item1.itemId, outcome: "held" }, signal()), /No ask_user_question has been posed/);

      // A quiz is not a re-entry answer; a dismissed question must be recorded as skipped
      session.messages.push(
        assistantMsg("m5", [
          toolCall("q_quiz", "quiz", { question: "Not ask?" }),
          toolCall("q_dismissed", "ask_user_question", { question: "Rebuild C1" }),
        ], BASE_TIME + 48 * HOUR + 2000),
        toolResultMsg("m6", "q_quiz", "quiz", { kind: "quiz", questionText: "Not ask?", dontKnow: false, answers: [], correct: true, answeredAt: "" }, BASE_TIME + 48 * HOUR + 3000),
        toolResultMsg("m7", "q_dismissed", "ask_user_question", { kind: "ask", questionText: "Rebuild C1", dontKnow: false, answers: [], dismissed: true, answeredAt: "" }, BASE_TIME + 48 * HOUR + 4000),
      );
      await assert.rejects(() => recordTool.execute("r3", { itemId: item1.itemId, outcome: "missed" }, signal()), /dismissed.*skipped/i);

      // A question that is posed but not answered yet cannot back a record
      session.messages.push(assistantMsg("m7b", [toolCall("q_unanswered", "ask_user_question", { question: "Unanswered" })], BASE_TIME + 48 * HOUR + 4100));
      await assert.rejects(() => recordTool.execute("r4", { itemId: item1.itemId, outcome: "held" }, signal()), /not been answered/);

      session.messages.push(
        assistantMsg("m7c", [toolCall("q_good", "ask_user_question", { question: "Rebuild C1 again" })], BASE_TIME + 48 * HOUR + 4200),
        toolResultMsg("m8", "q_good", "ask_user_question", {
          kind: "ask",
          questionText: "Rebuild C1 again",
          dontKnow: false,
          answers: [],
          text: "Because of P1, C1 follows.",
          via: "ipad",
          notebook: [{ pageId: "pg_123456", pageNumber: 1, kind: "ink", version: 1, file: "pg_123456-v1.png", mimeType: "image/png" }],
          answeredAt: new Date(BASE_TIME + 48 * HOUR + 5000).toISOString(),
        }, BASE_TIME + 48 * HOUR + 5000),
      );

      // Valid non-skipped record reads learner answer, viaIpad, notebookAttached, appends recall.jsonl, closes item1
      const okRes = await recordTool.execute("r7", {
        itemId: item1.itemId,
        outcome: "held",
        note: "Clean derivation on iPad.",
      }, new AbortController().signal);
      assert.deepEqual(okRes.details, {
        itemId: item1.itemId,
        chainId: "arg_1",
        outcome: "held",
        conclusionName: "Conclusion 1",
        note: "Clean derivation on iPad.",
      });

      const log = readRecallLog(h.dataDirectory);
      assert.equal(log.length, 1);
      assert.equal(log[0]!.version, 1);
      assert.equal(log[0]!.trigger, "resume");
      assert.equal(log[0]!.gapHours, 48);
      assert.equal(log[0]!.agent, "teacher");
      assert.equal(log[0]!.questionToolCallId, "q_good");
      assert.deepEqual(log[0]!.answer, {
        text: "Because of P1, C1 follows.",
        viaIpad: true,
        notebookAttached: true,
      });
      assert.deepEqual(log[0]!.reference, {
        conclusion: { name: "Conclusion 1", statement: "Therefore C1." },
        premises: ["Because of P1."],
      });

      // Item1 is now closed (re-recording rejected)
      await assert.rejects(() => recordTool.execute("r8", { itemId: item1.itemId, outcome: "skipped" }, new AbortController().signal), /Unknown or already-closed/);

      // Corrupt item2 in state.json to remove its frozen reference -> rejected
      const st = readState(h.dataDirectory);
      const open2 = st.sessions["chat_t"]!.openItems.find(i => i.itemId === item2.itemId)!;
      const savedRef = open2.reference;
      delete open2.reference;
      writeState(h.dataDirectory, st);
      await assert.rejects(() => recordTool.execute("r9", { itemId: item2.itemId, outcome: "skipped" }, new AbortController().signal), /no frozen reference/);

      // One answer backs one record: q_good is used, so item2 has no answer of its own
      open2.reference = savedRef;
      writeState(h.dataDirectory, st);
      await assert.rejects(() => recordTool.execute("r9b", { itemId: item2.itemId, outcome: "held" }, new AbortController().signal), /not been answered/);

      // Record skipped without an answer
      open2.reference = savedRef;
      writeState(h.dataDirectory, st);
      await recordTool.execute("r10", { itemId: item2.itemId, outcome: "skipped" }, new AbortController().signal);
      assert.equal(readRecallLog(h.dataDirectory).length, 2);
      assert.equal(readRecallLog(h.dataDirectory)[1]!.outcome, "skipped");
      assert.equal(readRecallLog(h.dataDirectory)[1]!.answer, null);

      // No open items left -> reentry_record is no longer offered
      assert.deepEqual(h.toolsFor("chat_t", "teacher"), []);

      // Prober limit of 2 non-skipped records per session
      const proberSession = makeSession("chat_prober", [userMsg("u0", "New topic", BASE_TIME + 60 * HOUR)]);
      h.sessions.set("chat_prober", proberSession);
      h.graph = makeGraph(
        [p, c1, c2, c3],
        [
          makeChain("arg_1", ["p1"], "c1", [{ chatId: "chat_t", messageId: "m0" }]),
          makeChain("arg_2", ["p1"], "c2", [{ chatId: "chat_t", messageId: "m0" }]),
          makeChain("arg_3", ["p1"], "c3", [{ chatId: "chat_t", messageId: "m0" }]),
        ],
        { chat_t: "Teach Session" },
      );

      const priorTool = h.toolsFor("chat_prober", "prober").find(t => t.name === "reentry_prior")!;
      const priorRes = await priorTool.execute("call_prior", {}, new AbortController().signal);
      const priorItems = (priorRes.details as { items: Array<{ itemId: string }> }).items;
      assert.equal(priorItems.length, 3);

      proberSession.messages.push(
        assistantMsg("pm1", [toolCall("call_prior", "reentry_prior", {})], BASE_TIME + 60 * HOUR + 100),
        toolResultMsg("pm2", "call_prior", "reentry_prior", priorRes.details, BASE_TIME + 60 * HOUR + 101),
        assistantMsg("pm3", [
          toolCall("pq1", "ask_user_question", { question: "Q1" }),
          toolCall("pq2", "ask_user_question", { question: "Q2" }),
          toolCall("pq3", "ask_user_question", { question: "Q3" }),
        ], BASE_TIME + 60 * HOUR + 200),
        toolResultMsg("pm4", "pq1", "ask_user_question", { kind: "ask", questionText: "Q1", dontKnow: false, answers: [], text: "A1", answeredAt: "" }, BASE_TIME + 60 * HOUR + 300),
        toolResultMsg("pm5", "pq2", "ask_user_question", { kind: "ask", questionText: "Q2", dontKnow: false, answers: [], text: "A2", answeredAt: "" }, BASE_TIME + 60 * HOUR + 400),
        toolResultMsg("pm6", "pq3", "ask_user_question", { kind: "ask", questionText: "Q3", dontKnow: false, answers: [], text: "A3", answeredAt: "" }, BASE_TIME + 60 * HOUR + 500),
      );

      const proberRecord = h.toolsFor("chat_prober", "prober").find(t => t.name === "reentry_record")!;
      await proberRecord.execute("pr1", { itemId: priorItems[0]!.itemId, outcome: "held" }, new AbortController().signal);
      await proberRecord.execute("pr2", { itemId: priorItems[1]!.itemId, outcome: "partial" }, new AbortController().signal);
      // 3rd non-skipped prober record MUST be refused!
      await assert.rejects(
        () => proberRecord.execute("pr3", { itemId: priorItems[2]!.itemId, outcome: "held" }, new AbortController().signal),
        /At most 2 non-skipped prober/,
      );
      // Skipped is still allowed on the 3rd item
      await proberRecord.execute("pr4", { itemId: priorItems[2]!.itemId, outcome: "skipped" }, new AbortController().signal);
      const proberLog = readRecallLog(h.dataDirectory).filter(entry => entry.chatId === "chat_prober");
      assert.deepEqual(proberLog.map(entry => entry.questionToolCallId), ["pq1", "pq2", null]);
      assert.deepEqual(proberLog.map(entry => entry.answer?.text ?? null), ["A1", "A2", null]);
    } finally {
      h.cleanup();
    }
  });
});

describe("File-format version refusal", () => {
  it("refuses to read or rewrite settings.json, state.json, and recall.jsonl when format version is newer", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-reentry-version-"));
    try {
      const futureSettings = JSON.stringify({ version: 2, gapHours: 24, revision: 1 }) + "\n";
      fs.writeFileSync(path.join(dir, SETTINGS_FILENAME), futureSettings, "utf8");
      assert.throws(() => readSettings(dir), UnsupportedFormatVersionError);
      assert.throws(() => saveSettings(dir, 48), UnsupportedFormatVersionError);
      assert.equal(fs.readFileSync(path.join(dir, SETTINGS_FILENAME), "utf8"), futureSettings);

      const futureState = JSON.stringify({ version: 2, sessions: {} }) + "\n";
      fs.writeFileSync(path.join(dir, STATE_FILENAME), futureState, "utf8");
      assert.throws(() => readState(dir), UnsupportedFormatVersionError);
      assert.throws(() => writeState(dir, { version: 1, sessions: {} }), UnsupportedFormatVersionError);
      assert.equal(fs.readFileSync(path.join(dir, STATE_FILENAME), "utf8"), futureState);

      const futureRecall = JSON.stringify({ version: 2, chatId: "c1" }) + "\n";
      fs.writeFileSync(path.join(dir, RECALL_LOG_FILENAME), futureRecall, "utf8");
      assert.throws(() => readRecallLog(dir), UnsupportedFormatVersionError);
      assert.throws(() => appendRecallRecord(dir, {
        version: 1,
        timestamp: new Date().toISOString(),
        chatId: "c1",
        agent: "teacher",
        trigger: "resume",
        gapHours: 24,
        itemId: "re_1",
        chainId: "arg_1",
        reference: { conclusion: { name: "C", statement: "C" }, premises: ["P"] },
        questionToolCallId: null,
        answer: null,
        outcome: "skipped",
        note: null,
      }), UnsupportedFormatVersionError);
      assert.equal(fs.readFileSync(path.join(dir, RECALL_LOG_FILENAME), "utf8"), futureRecall);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
