/**
 * THE canonical prompt-segment discovery + override resolution (P2
 * reconciliation, 2026-09-19). The agent layer owns it because composition
 * lives here: composeInstructions (teacher-agent.ts) composes through
 * effectivePromptSegments, and the discovery reads THIS layer's own tree
 * (src/agent/prompts — base, shared/, per-agent fragments) — the exact
 * rules the pre-P2 loader used, now in one place.
 *
 * The architecture law pins the layout: the agent layer never imports the
 * store adapters, so the override-file READ lives here too (config-anchored
 * static file, same discipline as reading the source fragments); the
 * override-file CRUD (write/delete/list — the mutating store behind the
 * core port) stays in src/store/prompt-overrides.ts. Both sides share the
 * pure path grammar (src/core/prompt-segments.ts).
 *
 * SEGMENTS: the SHARED base (src/agent/system-prompt.md), then every
 * numeric-prefix *.md fragment in the agent's own directory (sorted by
 * filename), then the shared/ fragments directory (composed by BOTH
 * agents as a trailing appendix — the 2026-09-27 reorder). The segment
 * list adapts to the code: an override keyed to a segment the source no
 * longer ships stops composing automatically.
 *
 * OVERRIDES: override files mirror the source layout under
 * config.PROMPTS_OVERRIDE_DIR — "system-prompt.md" at the root,
 * "shared/<file>", "teacher/<file>" / "prober/<file>". File presence is NOT
 * the override: the settings SWITCH is (owner decision) — the user keeps
 * their file and flips back to the source default to compare.
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS, PROMPTS_OVERRIDE_DIR } from "../../config.ts";
import { FRAGMENT_RE, isValidSegmentPath, type PromptAgent, type PromptSegmentInfo } from "../core/prompt-segments.ts";

function statKey(target: string, expectDir: boolean): string | null {
	try {
		const st = fs.statSync(/* turbopackIgnore: true */ target, { bigint: true });
		if (expectDir ? !st.isDirectory() : !st.isFile()) return null;
		return expectDir ? `${st.ino}:${st.mtimeNs}:${st.ctimeNs}` : `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
	} catch {
		return null;
	}
}

function agentCache<T>(name: string, init: () => T): T {
	const key = Symbol.for(`lh.cache.${name}`);
	const g = globalThis as Record<symbol, unknown>;
	let value = g[key] as T | undefined;
	if (value === undefined) {
		value = init();
		g[key] = value;
	}
	return value;
}

function readCachedText(filePath: string, cacheName: string): string | null {
	const cache = agentCache<Map<string, { statKey: string; value: string | null }>>(cacheName, () => new Map());
	const key = statKey(filePath, false);
	if (key === null) {
		cache.delete(filePath);
		return null;
	}
	const hit = cache.get(filePath);
	if (hit && hit.statKey === key) return hit.value;
	let content: string | null;
	try {
		content = fs.readFileSync(filePath, "utf-8");
	} catch {
		content = null;
	}
	cache.set(filePath, { statKey: key, value: content });
	return content;
}

const PROMPTS_DIR = path.join(PATHS.root, "src", "agent", "prompts");
const SAVED_SESSION_EVIDENCE_FILE = "18-saved-session-evidence.md";
export const SAVED_SESSION_EVIDENCE_SEGMENT = `shared/${SAVED_SESSION_EVIDENCE_FILE}`;

/** Shared fragments the PRACTICE agent composes: the VOICE, ACCURACY,
 *  and MENTAL-MODEL chunks joined the formatting guide (owner rounds 13
 *  and the prompt-refinement round of 2026-10-07) — personality, the
 *  truth contract, and the thinking-fields doctrine are ONE law across
 *  every agent. The question/confidence/file mechanics stay out
 *  (practice has no such tools). */
const PRACTICE_SHARED_FRAGMENTS = ["10-voice.md", "15-accuracy.md", "16-mental-model.md", "17-learning-evidence.md",
	SAVED_SESSION_EVIDENCE_FILE, "35-side-conversations.md", "40-formatting.md"];

/** Absolute path for an override file (unchecked — validate first). */
function overrideFileFor(segmentPath: string): string {
	return path.join(PROMPTS_OVERRIDE_DIR, ...segmentPath.split("/"));
}

/** Read one override file, or null when absent/invalid — the composition
 *  side's reader (the store's readOverride is the same mirror layout,
 *  kept separate because the layers may not import each other). */
export function readPromptOverride(segmentPath: string): string | null {
	if (!isValidSegmentPath(segmentPath)) return null;
	return readCachedText(overrideFileFor(segmentPath), "prompt-overrides");
}

/** List the SOURCE segments for one agent, in composition order — the
 *  shared base, then the agent's own fragments sorted by filename, then
 *  the shared/ fragments (the 2026-09-27 reorder: the agent's job and
 *  method lead; the shared tool/file/format mechanics are an appendix).
 *  The exact order composeInstructions composes them in. */
export function listSourceSegments(agent: PromptAgent): Array<{ path: string; shared: boolean; file: string }> {
	const dir = path.join(PROMPTS_DIR, agent);
	const sharedDir = path.join(PROMPTS_DIR, "shared");
	const key = `${agent}|${statKey(dir, true) ?? "-"}|${statKey(sharedDir, true) ?? "-"}`;
	const cache = agentCache<Map<string, { key: string; value: Array<{ path: string; shared: boolean; file: string }> }>>("prompt-segment-list", () => new Map());
	const hit = cache.get(agent);
	if (hit && hit.key === key) return hit.value;

	const segments: Array<{ path: string; shared: boolean; file: string }> = agent === "practice" ? [] : [
		{ path: "system-prompt.md", shared: true, file: PATHS.teacherPrompt },
	];
	if (fs.existsSync(dir)) {
		const fragments = fs.readdirSync(dir).filter((f) => FRAGMENT_RE.test(f)).sort();
		for (const f of fragments) {
			segments.push({ path: `${agent}/${f}`, shared: false, file: path.join(dir, f) });
		}
	}
	if (fs.existsSync(sharedDir)) {
		// Practice shares selected doctrine, not the teaching mechanics.
		const allow = agent === "practice" ? PRACTICE_SHARED_FRAGMENTS : null;
		const sharedFragments = fs
			.readdirSync(sharedDir)
			.filter((f) => FRAGMENT_RE.test(f) && (allow === null || allow.includes(f)))
			.sort();
		for (const f of sharedFragments) {
			segments.push({ path: `shared/${f}`, shared: true, file: path.join(sharedDir, f) });
		}
	}
	cache.set(agent, { key, value: segments });
	return segments;
}

/**
 * The effective segment view for one agent — every segment with its source
 * text, override text, and effective switch state. `switches` is the
 * settings record's agent.prompts map (absent key = off); enabled =
 * switch on AND the override file exists.
 */
export function effectivePromptSegments(
	agent: PromptAgent,
	switches: Record<string, boolean>,
): PromptSegmentInfo[] {
	return listSourceSegments(agent).map((segment) => {
		const sourceText = readCachedText(segment.file, "prompt-sources") ?? "";
		const overrideText = readPromptOverride(segment.path);
		return {
			path: segment.path,
			sourceText,
			overrideText,
			enabled: switches[segment.path] === true && overrideText !== null,
			shared: segment.shared,
		};
	});
}

/** Every known segment path across both agents (route validation). */
export function allSegmentPaths(): string[] {
	const paths = new Set<string>();
	for (const agent of ["prober", "teacher", "practice"] as const) {
		for (const segment of listSourceSegments(agent)) paths.add(segment.path);
	}
	return [...paths].sort();
}
