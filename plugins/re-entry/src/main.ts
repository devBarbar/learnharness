import type {
  PluginFrontendContext,
  PluginSettingsSchema,
  PluginToolRenderProps,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
  ALLOWED_GAP_HOURS,
  DEFAULT_GAP_HOURS,
  parseReentryRecordDetails,
  parseSettingsView,
  type GapHours,
  type RecallOutcome,
  type SettingsView,
} from "./contract.ts";

const OUTCOME_LABELS: Record<RecallOutcome, string> = {
  held: "Held",
  partial: "Partial",
  missed: "Missed",
  skipped: "Skipped",
};

const OUTCOME_COLORS: Partial<Record<RecallOutcome, string>> = {
  held: "var(--color-green-500, #22c55e)",
  partial: "var(--color-amber-500, #f59e0b)",
  missed: "var(--color-red-500, #ef4444)",
};

const GAP_OPTIONS = ALLOWED_GAP_HOURS.map(hours => ({
  value: String(hours),
  label: `${hours} hours`,
}));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function combineSignals(a: AbortSignal, b: AbortSignal): AbortController {
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const parent of [a, b]) {
    if (parent.aborted) abort();
    else parent.addEventListener("abort", abort, { once: true });
  }
  controller.signal.addEventListener("abort", () => {
    a.removeEventListener("abort", abort);
    b.removeEventListener("abort", abort);
  }, { once: true });
  return controller;
}

function mountRecordTool(
  container: HTMLElement,
  ui: Pick<PluginFrontendContext["ui"], "mountBadge">,
  tool: PluginToolRenderProps,
): () => void {
  if (tool.signal.aborted) return () => {};
  const doc = container.ownerDocument;
  const root = doc.createElement("div");
  root.className = "lh-reentry-record";
  let badge: ReturnType<PluginFrontendContext["ui"]["mountBadge"]> | undefined;
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    tool.signal.removeEventListener("abort", dispose);
    try { badge?.dispose(); }
    finally { root.remove(); }
  };
  tool.signal.addEventListener("abort", dispose, { once: true });

  try {
    if (tool.state === "output-error") {
      root.classList.add("lh-reentry-record--error");
      root.textContent = tool.errorText || "Could not record re-entry result.";
      container.append(root);
      return dispose;
    }

    if (tool.state !== "output-available") {
      root.classList.add("lh-reentry-record--pending");
      root.textContent = "Recording recall…";
      container.append(root);
      return dispose;
    }

    const details = parseReentryRecordDetails(tool.output ?? tool.result?.details);
    if (!details) {
      root.textContent = "Re-entry result recorded.";
      container.append(root);
      return dispose;
    }

    root.dataset.outcome = details.outcome;
    const badgeSlot = doc.createElement("span");
    badgeSlot.className = "lh-reentry-record__badge";
    const conclusion = doc.createElement("span");
    conclusion.className = "lh-reentry-record__conclusion";
    conclusion.textContent = details.conclusionName;
    root.append(badgeSlot, conclusion);

    if (details.note) {
      const note = doc.createElement("span");
      note.className = "lh-reentry-record__note";
      note.textContent = `— ${details.note}`;
      root.append(note);
    }

    container.append(root);
    const color = OUTCOME_COLORS[details.outcome];
    badge = ui.mountBadge(
      badgeSlot,
      { text: OUTCOME_LABELS[details.outcome], ...(color ? { color } : {}) },
      { signal: tool.signal },
    );
    if (disposed) badge.dispose();
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

export function activate(ctx: PluginFrontendContext): () => void {
  let disposed = false;
  let current: SettingsView = { gapHours: DEFAULT_GAP_HOURS, revision: -1 };
  const settingsObservers = new Set<(settings: SettingsView, error?: string) => void>();

  const publish = (next: SettingsView) => {
    if (disposed || ctx.signal.aborted) return;
    if (next.revision < current.revision) return;
    current = next;
    for (const observer of settingsObservers) observer(current);
  };

  const reportError = (error: unknown) => {
    if (disposed || ctx.signal.aborted) return;
    const message = errorMessage(error);
    for (const observer of settingsObservers) observer(current, message);
  };

  const refreshSettings = async (): Promise<void> => {
    if (disposed || ctx.signal.aborted) return;
    try {
      const value = await ctx.call("get-settings");
      if (disposed || ctx.signal.aborted) return;
      publish(parseSettingsView(value));
    } catch (error) {
      reportError(error);
    }
  };

  const unregisterSettings = ctx.registerSettings((container, hostSignal) => {
    const scope = combineSignals(hostSignal, ctx.signal);
    const signal = scope.signal;
    const doc = container.ownerDocument;
    const root = doc.createElement("div");
    root.className = "lh-reentry-settings";
    const fields = doc.createElement("div");
    const errorEl = doc.createElement("p");
    errorEl.className = "lh-reentry-settings__error";
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    root.append(fields, errorEl);
    container.append(root);

    let rowsHandle: PluginWidgetHandle<PluginSettingsSchema> | undefined;
    let loading = current.revision < 0;

    const showError = (message?: string) => {
      if (signal.aborted) return;
      errorEl.textContent = message ?? "";
      errorEl.hidden = !message;
    };

    const buildRows = (gapHours: GapHours, disabled: boolean): PluginSettingsSchema => ({
      rows: [
        {
          key: "gapHours",
          type: "dropdown",
          label: "Gap length",
          description: "How long you need to be away from a teaching session before Re-entry asks you to rebuild earlier reasoning.",
          value: String(gapHours),
          options: GAP_OPTIONS,
          disabled,
          async onChange(selected) {
            const parsed = Number(selected);
            try {
              const saved = parseSettingsView(await ctx.call("set-gap-hours", { gapHours: parsed }));
              if (signal.aborted) return;
              showError(undefined);
              publish(saved);
            } catch (error) {
              showError(errorMessage(error));
              throw error;
            }
          },
        },
      ],
    });

    rowsHandle = ctx.ui.mountSettingsRows(fields, buildRows(current.gapHours, loading), { signal });

    const observer = (settings: SettingsView, error?: string) => {
      if (signal.aborted) return;
      loading = false;
      showError(error);
      rowsHandle?.update(buildRows(settings.gapHours, false));
    };
    settingsObservers.add(observer);
    signal.addEventListener("abort", () => settingsObservers.delete(observer), { once: true });

    void refreshSettings();

    return () => {
      scope.abort();
      rowsHandle?.dispose();
      root.remove();
    };
  });

  const unregisterToolRenderer = ctx.registerToolRenderer({
    toolName: "reentry_record",
    mount(container, tool) {
      return mountRecordTool(container, ctx.ui, tool);
    },
  });

  const unregisterNotification = ctx.onNotification(event => {
    if (event.pluginId === ctx.manifest.id && event.topic === "settings-changed") {
      try { publish(parseSettingsView(event.data)); }
      catch { /* ignore malformed live hints; resync reads authoritative state */ }
    }
  });

  const unregisterResync = ctx.onResync(() => {
    void refreshSettings();
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unregisterResync();
    unregisterNotification();
    unregisterToolRenderer();
    unregisterSettings();
    settingsObservers.clear();
  };
  ctx.cleanup(dispose);
  return dispose;
}
