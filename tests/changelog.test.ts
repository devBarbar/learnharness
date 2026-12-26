import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { changelog, compareVersions, currentVersion, formatChangelogDate } from "../src/core/changelog.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-changelog-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("versions compare by number and dates read the same everywhere", () => {
	assert.ok(compareVersions("1.10", "1.9") > 0);
	assert.ok(compareVersions("1.9", "1.10") < 0);
	assert.ok(compareVersions("2.0", "1.99") > 0);
	assert.equal(compareVersions("1.0", "1"), 0);
	assert.equal(formatChangelogDate("2026-12-26"), "26 Dec 2026");
	assert.equal(formatChangelogDate("2027-01-05"), "5 Jan 2027");
});

test("changelog.json lists every release newest first with a date and readable points", () => {
	const raw = JSON.parse(fs.readFileSync(new URL("../changelog.json", import.meta.url), "utf8"));
	assert.deepEqual(Object.keys(raw), ["versions"]);
	assert.ok(changelog.length > 0);
	assert.equal(currentVersion, changelog[0]!.version);
	const today = new Date().toISOString().slice(0, 10);
	changelog.forEach((entry, index) => {
		const name = `version ${entry.version}`;
		assert.deepEqual(Object.keys(entry).filter(key => !["version", "date", "app", "points"].includes(key)), [], name);
		// Apple reads the same string as the TestFlight version.
		assert.match(entry.version, /^[1-9]\d*\.(0|[1-9]\d*)$/, name);
		assert.match(entry.date, /^\d{4}-\d{2}-\d{2}$/, name);
		assert.equal(new Date(entry.date + "T00:00:00Z").toISOString().slice(0, 10), entry.date, name);
		// A release made late in the evening west of Greenwich is one day ahead in UTC.
		assert.ok(entry.date <= new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10), `${name} is dated in the future`);
		if (entry.app !== undefined) assert.equal(entry.app, true, `${name}: leave "app" out unless it is true`);
		assert.ok(entry.points.length > 0, name);
		assert.equal(new Set(entry.points).size, entry.points.length, `${name} repeats a point`);
		for (const point of entry.points) {
			assert.equal(point, point.trim(), name);
			assert.match(point, /[.?!]$/, `${name}: "${point}" should end as a sentence`);
		}
		const older = changelog[index + 1];
		if (!older) return;
		assert.ok(compareVersions(entry.version, older.version) > 0, `${name} must come above ${older.version}`);
		assert.ok(entry.date >= older.date, `${name} is dated before ${older.version}`);
	});
});

test("paired devices read the same list and others get nothing", async () => {
	const { mobileGet } = await import("../src/server/companion/mobile-api.ts");
	const { companionStore } = await import("../src/store/companion.ts");
	const { hashCompanionToken } = await import("../src/server/companion/access.ts");
	const token = "n".repeat(43);
	companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
	const url = "http://localhost/api/mobile?view=changelog";
	assert.equal((await mobileGet(new Request(url))).status, 403);
	const response = await mobileGet(new Request(url, { headers: { "tailscale-user-login": "owner", "x-learnharness-mobile": token } }));
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { versions: changelog });
});
