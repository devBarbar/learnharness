import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { goalLibrary, type GoalLibrary } from "../core/performance.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatKey, globalCache, type StatCacheEntry } from "./fs-cache.ts";

const file = path.join(/* turbopackIgnore: true */ PATHS.data, "performance-goals.json");

export function performanceStoreStatKey(): string {
	return fileStatKey(file) ?? "missing";
}

export const performanceStore = {
	read(): GoalLibrary {
		const cache = globalCache<Map<string, StatCacheEntry<GoalLibrary>>>("performance-goals", () => new Map());
		const statKey = fileStatKey(file);
		if (statKey !== null) {
			const hit = cache.get(file);
			if (hit && hit.statKey === statKey) return structuredClone(hit.value);
		}
		try {
			const parsed = goalLibrary.parse(JSON.parse(fs.readFileSync(file, "utf8")));
			if (statKey !== null) cache.set(file, { statKey, value: parsed });
			return structuredClone(parsed);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			cache.delete(file);
			return { version: 1, revision: "00000000-0000-4000-8000-000000000000", goals: [] };
		}
	},
	write(state: GoalLibrary) {
		const valid = goalLibrary.parse(state);
		fs.mkdirSync(PATHS.data, { recursive: true });
		writeFileAtomicSync(file, JSON.stringify(valid), { mode: 0o600 });
		const cache = globalCache<Map<string, StatCacheEntry<GoalLibrary>>>("performance-goals", () => new Map());
		const nextKey = fileStatKey(file);
		if (nextKey !== null) cache.set(file, { statKey: nextKey, value: structuredClone(valid) });
		else cache.delete(file);
	},
};
