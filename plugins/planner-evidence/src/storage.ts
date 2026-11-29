import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { FORMAT_VERSION, isEvidenceEvent, isInstant, isRecord, type EvidenceEvent, type StateFile } from "./contract.ts";

export const STATE_FILENAME = "state.json";

export class UnsupportedFormatVersionError extends Error {
  readonly fileName: string;
  readonly foundVersion: unknown;

  constructor(fileName: string, foundVersion: unknown) {
    super(
      `Refusing to read or rewrite ${fileName}: unsupported format version ${String(foundVersion)} (this Planner Evidence build supports version ${FORMAT_VERSION}).`,
    );
    this.name = "UnsupportedFormatVersionError";
    this.fileName = fileName;
    this.foundVersion = foundVersion;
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

export function emptyState(): StateFile {
  return { version: FORMAT_VERSION, pending: [], accepted: {}, rejected: {} };
}

function instantsOf(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(value)) return out;
  for (const [id, at] of Object.entries(value)) if (isInstant(at)) out[id] = at;
  return out;
}

/** The bookkeeping can always be rebuilt from the saved sessions, and a resent
 * event counts once on the planner. So a damaged file reads as empty instead of
 * stopping the plugin; only a newer format version is refused. */
export function readState(dataDirectory: string): StateFile {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dataDirectory, STATE_FILENAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
    throw error;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return emptyState(); }
  if (!isRecord(parsed)) return emptyState();
  const version = parsed.version;
  if (typeof version === "number" && Number.isInteger(version) && version > FORMAT_VERSION) {
    throw new UnsupportedFormatVersionError(STATE_FILENAME, version);
  }
  if (version !== FORMAT_VERSION) return emptyState();
  const pending: EvidenceEvent[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(parsed.pending) ? parsed.pending : []) {
    if (!isEvidenceEvent(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    pending.push({ id: entry.id, kind: entry.kind, at: entry.at });
  }
  return { version: FORMAT_VERSION, pending, accepted: instantsOf(parsed.accepted), rejected: instantsOf(parsed.rejected) };
}

export function writeState(dataDirectory: string, state: StateFile): void {
  atomicWriteJson(path.join(dataDirectory, STATE_FILENAME), state);
}
