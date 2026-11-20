import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_GAP_HOURS,
  FORMAT_VERSION,
  isGapHours,
  isRecord,
  type GapHours,
  type RecallRecord,
  type SessionReentryState,
  type SettingsFile,
  type StateFile,
} from "./contract.ts";

export const SETTINGS_FILENAME = "settings.json";
export const STATE_FILENAME = "state.json";
export const RECALL_LOG_FILENAME = "recall.jsonl";

export class UnsupportedFormatVersionError extends Error {
  readonly fileName: string;
  readonly foundVersion: unknown;

  constructor(fileName: string, foundVersion: unknown) {
    super(
      `Refusing to read or rewrite ${fileName}: unsupported format version ${String(foundVersion)} (this Re-entry build supports version ${FORMAT_VERSION}).`,
    );
    this.name = "UnsupportedFormatVersionError";
    this.fileName = fileName;
    this.foundVersion = foundVersion;
  }
}

function assertSupportedVersion(version: unknown, fileName: string): asserts version is typeof FORMAT_VERSION {
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > FORMAT_VERSION) {
    throw new UnsupportedFormatVersionError(fileName, version);
  }
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, filePath);
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore close errors after failure */ }
    }
    try { fs.unlinkSync(temporary); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function emptySessionState(): SessionReentryState {
  return {
    pendingGap: null,
    handledGapMessageIds: [],
    priorCalled: false,
    openItems: [],
  };
}

export function readSettings(dataDirectory: string): SettingsFile {
  const filePath = path.join(dataDirectory, SETTINGS_FILENAME);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: FORMAT_VERSION, gapHours: DEFAULT_GAP_HOURS, revision: 0 };
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`Invalid ${SETTINGS_FILENAME}: expected a JSON object.`);
  assertSupportedVersion(parsed.version, SETTINGS_FILENAME);
  if (!isGapHours(parsed.gapHours)) {
    throw new Error(`Invalid ${SETTINGS_FILENAME}: unsupported gapHours value.`);
  }
  const revision = parsed.revision === undefined ? 0 : parsed.revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error(`Invalid ${SETTINGS_FILENAME}: invalid revision.`);
  }
  return { version: FORMAT_VERSION, gapHours: parsed.gapHours, revision };
}

export function saveSettings(dataDirectory: string, gapHours: GapHours): SettingsFile {
  const current = readSettings(dataDirectory);
  if (current.gapHours === gapHours) return current;
  if (current.revision === Number.MAX_SAFE_INTEGER) {
    throw new Error("Settings revision limit reached.");
  }
  const next: SettingsFile = {
    version: FORMAT_VERSION,
    gapHours,
    revision: current.revision + 1,
  };
  atomicWriteJson(path.join(dataDirectory, SETTINGS_FILENAME), next);
  return next;
}

export function readState(dataDirectory: string): StateFile {
  const filePath = path.join(dataDirectory, STATE_FILENAME);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: FORMAT_VERSION, sessions: {} };
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`Invalid ${STATE_FILENAME}: expected a JSON object.`);
  assertSupportedVersion(parsed.version, STATE_FILENAME);
  if (!isRecord(parsed.sessions)) {
    throw new Error(`Invalid ${STATE_FILENAME}: expected sessions map.`);
  }
  const sessions: Record<string, SessionReentryState> = {};
  for (const [chatId, entry] of Object.entries(parsed.sessions)) {
    if (!isRecord(entry)) continue;
    sessions[chatId] = {
      pendingGap: isRecord(entry.pendingGap) ? (entry.pendingGap as unknown as SessionReentryState["pendingGap"]) : null,
      handledGapMessageIds: Array.isArray(entry.handledGapMessageIds)
        ? entry.handledGapMessageIds.filter((id): id is string => typeof id === "string")
        : [],
      priorCalled: entry.priorCalled === true,
      openItems: Array.isArray(entry.openItems) ? (entry.openItems as SessionReentryState["openItems"]) : [],
    };
  }
  return { version: FORMAT_VERSION, sessions };
}

export function writeState(dataDirectory: string, state: StateFile): void {
  // Refuse to rewrite if a newer format version exists on disk.
  readState(dataDirectory);
  assertSupportedVersion(state.version, STATE_FILENAME);
  atomicWriteJson(path.join(dataDirectory, STATE_FILENAME), state);
}

export function readRecallLog(dataDirectory: string): RecallRecord[] {
  const filePath = path.join(dataDirectory, RECALL_LOG_FILENAME);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const records: RecallRecord[] = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;
    // A line torn by a crash mid-append must not disable the plugin: skip what
    // cannot be parsed, as the host does for its own JSONL ledgers. A readable
    // line with a newer format version still refuses the whole file.
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { continue; }
    if (!isRecord(parsed)) continue;
    assertSupportedVersion(parsed.version, RECALL_LOG_FILENAME);
    records.push(parsed as unknown as RecallRecord);
  }
  return records;
}

export function appendRecallRecord(dataDirectory: string, record: RecallRecord): void {
  // Validate existing file version before appending.
  readRecallLog(dataDirectory);
  assertSupportedVersion(record.version, RECALL_LOG_FILENAME);
  fs.mkdirSync(dataDirectory, { recursive: true });
  const filePath = path.join(dataDirectory, RECALL_LOG_FILENAME);
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
}
