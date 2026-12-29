import fs from "node:fs";
import path from "node:path";
import { SOURCE_ORGANIZATION_FILE } from "../../config.ts";
import { emptySourceOrganization, parseSourceOrganization } from "../core/source-organization.ts";
import type { SourceOrganizationStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatKey, globalCache, type StatCacheEntry } from "./fs-cache.ts";

function cloneOrg(org: ReturnType<typeof emptySourceOrganization>) {
	return {
		version: org.version,
		folders: org.folders.map((f) => ({ ...f, ...(f.defaultSources ? { defaultSources: f.defaultSources.map((s) => ({ ...s })) } : {}) })),
		placements: Object.fromEntries(Object.entries(org.placements).map(([k, v]) => [k, { ...v }])),
	};
}

export function sourceOrganizationStatKey(): string {
	return fileStatKey(SOURCE_ORGANIZATION_FILE) ?? "missing";
}

export const sourceOrganizationStore: SourceOrganizationStore = {
	read() {
		assertGraphFormat();
		const cache = globalCache<Map<string, StatCacheEntry<ReturnType<typeof emptySourceOrganization>>>>("source-org", () => new Map());
		const statKey = fileStatKey(SOURCE_ORGANIZATION_FILE);
		if (statKey !== null) {
			const hit = cache.get(SOURCE_ORGANIZATION_FILE);
			if (hit && hit.statKey === statKey) return cloneOrg(hit.value);
		}
		let raw: string;
		try { raw = fs.readFileSync(SOURCE_ORGANIZATION_FILE, "utf8"); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") {
				cache.delete(SOURCE_ORGANIZATION_FILE);
				return emptySourceOrganization();
			}
			throw error;
		}
		const parsed = parseSourceOrganization(JSON.parse(raw));
		if (statKey !== null) cache.set(SOURCE_ORGANIZATION_FILE, { statKey, value: parsed });
		return cloneOrg(parsed);
	},
	write(state) {
		assertGraphFormat();
		const valid = parseSourceOrganization(state);
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		ensureGraphFormat();
		writeFileAtomicSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(valid, null, "\t") + "\n");
		removeLeftoverTemps(SOURCE_ORGANIZATION_FILE); // crash leftovers could still place deleted sources
		const cache = globalCache<Map<string, StatCacheEntry<ReturnType<typeof emptySourceOrganization>>>>("source-org", () => new Map());
		const nextKey = fileStatKey(SOURCE_ORGANIZATION_FILE);
		if (nextKey !== null) cache.set(SOURCE_ORGANIZATION_FILE, { statKey: nextKey, value: cloneOrg(valid) });
		else cache.delete(SOURCE_ORGANIZATION_FILE);
		emit("sources-changed", {});
	},
};
