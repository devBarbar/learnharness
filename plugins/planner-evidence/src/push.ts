import type { ChatRecord } from "learnharness-plugin-api";
import {
  ACTIVITY_THROTTLE_MS,
  EVIDENCE_PATH,
  MAX_EVENTS_PER_REQUEST,
  MAX_EVENT_AGE_MS,
  REQUEST_TIMEOUT_MS,
  TOKEN_VARIABLE,
  URL_VARIABLE,
  isRecord,
  type EvidenceEvent,
  type PlannerConfig,
  type StateFile,
} from "./contract.ts";
import { deriveEvents, eventId } from "./events.ts";
import { readState, writeState } from "./storage.ts";

export interface PlannerConfigRead {
  /** Null unless both values are present and usable. */
  config: PlannerConfig | null;
  /** A half-finished setup worth one log line. Never contains the token. */
  problem: string | null;
}

/** Both values or nothing: with neither set the plugin stays silent. */
export function readPlannerConfig(env: Record<string, string | undefined>): PlannerConfigRead {
  const url = env[URL_VARIABLE]?.trim() ?? "";
  const token = env[TOKEN_VARIABLE]?.trim() ?? "";
  if (!url && !token) return { config: null, problem: null };
  if (!url) return { config: null, problem: `${TOKEN_VARIABLE} is set but ${URL_VARIABLE} is not; nothing is sent.` };
  if (!token) return { config: null, problem: `${URL_VARIABLE} is set but ${TOKEN_VARIABLE} is not; nothing is sent.` };
  let parsed: URL | null = null;
  try { parsed = new URL(url); } catch { /* reported below */ }
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return { config: null, problem: `${URL_VARIABLE} is not an http(s) URL; nothing is sent.` };
  }
  return { config: { url: url.replace(/\/+$/, ""), token }, problem: null };
}

export interface EvidencePusherOptions {
  /** The plugin's own writable directory. */
  dataDirectory: string;
  getSession(id: string): ChatRecord | null;
  /** Read at every run; null means not configured. */
  config(): PlannerConfig | null;
  fetch: typeof globalThis.fetch;
  now?: () => number;
  timeZone?: () => string;
  /** One short line per failure. Never receives the token. */
  log?: (line: string) => void;
  /** Aborted when the plugin is switched off. */
  signal?: AbortSignal;
}

export interface EvidencePusher {
  /** A session's turn was saved: note its new events, then send what is pending. */
  settle(chatId: string): Promise<void>;
  /** Live study activity (such as a notebook save): record at most once per minute and send. */
  activity(chatId: string): Promise<void>;
  /** Send what is pending (startup retry). */
  flush(): Promise<void>;
}

type PushTask =
  | { kind: "settle"; chatId: string }
  | { kind: "activity"; chatId: string }
  | { kind: "flush" };

const ACTIVITY_ID_PREFIX = "lh:activity:";

function latestActivityMs(state: StateFile): number | null {
  let latest: number | null = null;
  const note = (at: string) => {
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && (latest === null || ms > latest)) latest = ms;
  };
  for (const event of state.pending) {
    if (event.kind === "activity") note(event.at);
  }
  for (const settled of [state.accepted, state.rejected]) {
    for (const [id, at] of Object.entries(settled)) {
      if (id.startsWith(ACTIVITY_ID_PREFIX)) note(at);
    }
  }
  return latest;
}

type BatchOutcome = "accepted" | "rejected" | "kept";

function failureReason(error: unknown): string {
  if (isRecord(error)) {
    if (isRecord(error.cause) && typeof error.cause.code === "string") return error.cause.code;
    if (typeof error.name === "string" && error.name) return error.name;
  }
  return "error";
}

/** Sends each event once and keeps the bookkeeping. Every run is serialized,
 * and no run ever rejects: a failure is one log line and a later retry. */
export function createEvidencePusher(options: EvidencePusherOptions): EvidencePusher {
  const now = options.now ?? Date.now;
  const timeZone = options.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const log = options.log ?? (() => {});
  const { signal } = options;
  let tail: Promise<void> = Promise.resolve();
  /** 401 and 503 are logged once, not at every retry. */
  let refusedStatus: number | null = null;

  /** Drops events older than the planner can count. Returns whether anything changed. */
  function prune(state: StateFile, cutoff: number): boolean {
    let changed = false;
    const fresh = state.pending.filter(event => Date.parse(event.at) >= cutoff);
    if (fresh.length !== state.pending.length) { state.pending = fresh; changed = true; }
    for (const settled of [state.accepted, state.rejected]) {
      for (const [id, at] of Object.entries(settled)) {
        if (Date.parse(at) < cutoff) { delete settled[id]; changed = true; }
      }
    }
    return changed;
  }

  function collect(state: StateFile, chatId: string, cutoff: number): boolean {
    const session = options.getSession(chatId);
    if (!session) return false;
    const known = new Set(state.pending.map(event => event.id));
    let changed = false;
    for (const event of deriveEvents(session)) {
      if (Date.parse(event.at) < cutoff) continue;
      if (known.has(event.id) || Object.hasOwn(state.accepted, event.id) || Object.hasOwn(state.rejected, event.id)) continue;
      known.add(event.id);
      state.pending.push(event);
      changed = true;
    }
    return changed;
  }

  function recordActivity(state: StateFile, chatId: string, atMs: number, cutoff: number): boolean {
    if (!chatId || !Number.isFinite(atMs) || atMs < cutoff) return false;
    const latest = latestActivityMs(state);
    if (latest !== null && atMs - latest < ACTIVITY_THROTTLE_MS) return false;
    const id = eventId("activity", chatId, String(atMs));
    if (
      state.pending.some(event => event.id === id)
      || Object.hasOwn(state.accepted, id)
      || Object.hasOwn(state.rejected, id)
    ) {
      return false;
    }
    state.pending.push({ id, kind: "activity", at: new Date(atMs).toISOString() });
    return true;
  }

  async function post(config: PlannerConfig, batch: readonly EvidenceEvent[]): Promise<BatchOutcome> {
    const count = `${batch.length} event${batch.length === 1 ? "" : "s"}`;
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await options.fetch(`${config.url}${EVIDENCE_PATH}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
          "x-time-zone": timeZone(),
        },
        // Spelled out field by field: nothing but identity, kind and time is sent.
        body: JSON.stringify({ events: batch.map(event => ({ id: event.id, kind: event.kind, at: event.at })) }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (!signal?.aborted) log(`Planner unreachable (${failureReason(error)}); ${count} stay pending.`);
      return "kept";
    }
    const status = response.status;
    try { await response.body?.cancel(); } catch { /* the answer's body is not needed */ }
    if (status === 401 || status === 503) {
      if (refusedStatus !== status) {
        refusedStatus = status;
        log(status === 401
          ? `Planner refused the token (401); events stay pending until ${TOKEN_VARIABLE} is corrected.`
          : "Planner has no evidence token configured (503); events stay pending.");
      }
      return "kept";
    }
    if (status === 400) {
      refusedStatus = null;
      log(`Planner could not read ${count} (400); dropped.`);
      return "rejected";
    }
    if (status >= 200 && status < 300) {
      refusedStatus = null;
      return "accepted";
    }
    log(`Planner answered ${status}; ${count} stay pending.`);
    return "kept";
  }

  async function run(config: PlannerConfig, task: PushTask): Promise<void> {
    const state = readState(options.dataDirectory);
    const currentMs = now();
    const cutoff = currentMs - MAX_EVENT_AGE_MS;
    let changed = prune(state, cutoff);
    if (task.kind === "settle" && collect(state, task.chatId, cutoff)) changed = true;
    if (task.kind === "activity") {
      if (!recordActivity(state, task.chatId, currentMs, cutoff)) {
        if (changed) writeState(options.dataDirectory, state);
        return;
      }
      changed = true;
    }
    if (changed) {
      state.pending.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      // Saved before sending, so what cannot be sent now is retried after a restart.
      writeState(options.dataDirectory, state);
    }
    while (state.pending.length > 0) {
      const batch = state.pending.slice(0, MAX_EVENTS_PER_REQUEST);
      const outcome = await post(config, batch);
      if (outcome === "kept" || signal?.aborted) return;
      const settled = outcome === "accepted" ? state.accepted : state.rejected;
      for (const event of batch) settled[event.id] = event.at;
      state.pending = state.pending.slice(batch.length);
      writeState(options.dataDirectory, state);
    }
  }

  function enqueue(task: PushTask): Promise<void> {
    const next = tail.then(async () => {
      let token = "";
      try {
        if (signal?.aborted) return;
        const config = options.config();
        if (!config) return;
        token = config.token;
        await run(config, task);
      } catch (error) {
        const message = error instanceof Error ? error.message : "unknown error";
        // No error here is expected to carry the token; it is removed regardless.
        log(`Could not push evidence: ${token ? message.split(token).join("[token]") : message}`);
      }
    });
    tail = next;
    return next;
  }

  return {
    settle: chatId => enqueue({ kind: "settle", chatId }),
    activity: chatId => enqueue({ kind: "activity", chatId }),
    flush: () => enqueue({ kind: "flush" }),
  };
}
