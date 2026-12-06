import type { PluginBackendContext } from "learnharness-plugin-api";
import { createEvidencePusher, readPlannerConfig } from "./push.ts";

export interface BackendDependencies {
  /** Read at every push, so the values are never captured or copied. */
  env: Record<string, string | undefined>;
  fetch: typeof globalThis.fetch;
  log: (line: string) => void;
  now?: () => number;
}

export interface PlannerEvidenceBackend {
  dispose(): void;
  /** Resolves once every push scheduled so far has finished. */
  idle(): Promise<void>;
}

export function start(ctx: PluginBackendContext, dependencies: BackendDependencies): PlannerEvidenceBackend {
  let disposed = false;
  const scheduled = new Set<Promise<void>>();
  const pusher = createEvidencePusher({
    dataDirectory: ctx.dataDirectory,
    getSession: id => ctx.learning.getSession(id),
    config: () => readPlannerConfig(dependencies.env).config,
    fetch: dependencies.fetch,
    log: dependencies.log,
    signal: ctx.signal,
    ...(dependencies.now ? { now: dependencies.now } : {}),
  });

  // Nothing here runs on the caller's stack: the event is emitted while a turn
  // settles, and reading the session or reaching the planner must not hold it up.
  const schedule = (work: () => Promise<void>) => {
    const task = new Promise<void>(resolve => {
      setImmediate(() => {
        if (disposed || ctx.signal.aborted) { resolve(); return; }
        void work().then(resolve, resolve);
      });
    });
    scheduled.add(task);
    void task.then(() => { scheduled.delete(task); });
  };

  const problem = readPlannerConfig(dependencies.env).problem;
  if (problem) dependencies.log(problem);

  const unsubscribe = ctx.events.on(event => {
    if (event.type === "turn-settled") {
      const { chatId } = event;
      schedule(() => pusher.settle(chatId));
      return;
    }
    if (event.type === "notebook-changed") {
      const { chatId } = event;
      schedule(() => pusher.activity(chatId));
    }
  });
  // Events a previous run could not send are retried at startup.
  schedule(() => pusher.flush());

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
    },
    async idle() {
      while (scheduled.size > 0) await Promise.all([...scheduled]);
    },
  };
}

export function activate(ctx: PluginBackendContext): () => void {
  return start(ctx, {
    env: process.env,
    fetch: (input, init) => globalThis.fetch(input, init),
    log: line => console.warn(`[planner-evidence] ${line}`),
  }).dispose;
}
