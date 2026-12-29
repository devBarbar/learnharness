/**
 * Stat-validated in-memory cache helpers for local fs JSON/JSONL stores.
 *
 * All caches live on globalThis (Symbol.for) so separate Next.js route bundles
 * share one warm cache and see writes immediately. Every entry is validated
 * against nanosecond file metadata (ino, size, mtimeNs, ctimeNs), so external
 * edits, atomic renames, in-place writes, and test fixtures never read stale
 * data.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export function globalCache<T>(name: string, init: () => T): T {
	const key = Symbol.for(`lh.cache.${name}`);
	const g = globalThis as Record<symbol, unknown>;
	let value = g[key] as T | undefined;
	if (value === undefined) {
		value = init();
		g[key] = value;
	}
	return value;
}

/** Nanosecond file fingerprint, or null when missing/inaccessible. */
export function fileStatKey(filePath: string): string | null {
	try {
		const st = fs.statSync(/* turbopackIgnore: true */ filePath, { bigint: true });
		if (!st.isFile()) return null;
		return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
	} catch {
		return null;
	}
}

/** Nanosecond directory fingerprint, or null when missing/not a directory. */
export function dirStatKey(dirPath: string): string | null {
	try {
		const st = fs.statSync(/* turbopackIgnore: true */ dirPath, { bigint: true });
		if (!st.isDirectory()) return null;
		return `${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
	} catch {
		return null;
	}
}

export interface StatCacheEntry<T> {
	statKey: string;
	value: T;
}

export interface DirFileEntry {
	name: string;
	filePath: string;
	statKey: string;
}

interface DirListingCache {
	dirKey: string;
	names: string[];
}

/**
 * List files in `dirPath` matching `ext` and compute a combined signature over
 * every file's nanosecond stat metadata. Re-runs `readdirSync` only when the
 * directory's own stat key changes, while still checking each file's stat key
 * so in-place edits are detected immediately.
 */
export function scanDirectoryFiles(
	dirPath: string,
	ext: string,
	cacheName: string,
): { exists: boolean; entries: DirFileEntry[]; sig: string } {
	const cache = globalCache<Map<string, DirListingCache>>(cacheName, () => new Map());
	const dKey = dirStatKey(dirPath);
	if (dKey === null) {
		cache.delete(dirPath);
		return { exists: false, entries: [], sig: "missing" };
	}
	let listing = cache.get(dirPath);
	if (!listing || listing.dirKey !== dKey) {
		let names: string[];
		try {
			names = fs
				.readdirSync(/* turbopackIgnore: true */ dirPath)
				.filter((name) => name.endsWith(ext))
				.sort();
		} catch {
			cache.delete(dirPath);
			return { exists: false, entries: [], sig: "missing" };
		}
		listing = { dirKey: dKey, names };
		cache.set(dirPath, listing);
	}
	const entries: DirFileEntry[] = [];
	const parts: string[] = [dKey];
	for (const name of listing.names) {
		const filePath = path.join(/* turbopackIgnore: true */ dirPath, name);
		const sKey = fileStatKey(filePath);
		if (sKey === null) continue;
		entries.push({ name, filePath, statKey: sKey });
		parts.push(`${name}=${sKey}`);
	}
	return { exists: true, entries, sig: parts.join("|") };
}
