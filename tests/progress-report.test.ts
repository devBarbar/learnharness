/** The report behind Progress, from a scratch profile with synthetic lessons. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { Filed } from "../src/core/session-folders.ts";
import type { Sky } from "../src/core/sky.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-progress-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { PATHS } = await import("../config.ts");
const { GET } = await import("../app/api/study/route.ts");
const { mobileGet } = await import("../src/server/companion/mobile-api.ts");
const { deleteChatSession } = await import("../src/server/chats.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { stores } = await import("../src/server/stores.ts");
const { companionStore } = await import("../src/store/companion.ts");
const { hashCompanionToken } = await import("../src/server/companion/access.ts");
const token = "p".repeat(43);
companionStore.writeConfig({ enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)] });
const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token };
// The first starting check opens at request time on each device.
const read = async (response: Response): Promise<{ sky?: Sky; folders: Record<string, Filed> }> => {
	const { sky, folders } = JSON.parse(await response.text(), (key, value) => key === "due" ? undefined : value);
	return { sky, folders };
};
const desktop = async () => read(await GET(new Request("http://localhost/api/study")));
const phone = async () => read(await mobileGet(new Request("http://localhost/api/mobile?view=study", { headers })));

const tree = { version: 1, nodes: [{ id: "a", title: "Rates" }, { id: "b", title: "Speed" }], edges: [{ from: "a", to: "b" }] };
const idea = (id: string, chatId: string, messageId = "") => stores.graphStore.appendNode({ id, name: id, statement: "Private statement of " + id, aliases: [],
	createdAt: new Date().toISOString(), provenance: [{ chatId, messageId }] });

test("desktop and phone get the same sky, also after a lesson is deleted and its ideas kept", async () => {
	assert.equal(PATHS.data, root, "isolate fixtures from the real store");
	assert.deepEqual(await desktop(), { sky: undefined, folders: {} });
	const { id } = stores.chatStore.createChat("Rates of change"), talk = stores.chatStore.createChat("Small talk").id;
	stores.chatStore.saveTree(id, tree);
	stores.chatStore.saveMessages(id, [{ ...fauxAssistantMessage([fauxText("Private explanation")]), id: "passage" },
		{ ...fauxAssistantMessage([fauxToolCall("quiz", { type: "check", nodeId: "a", question: "Private question" }, { id: "call" })], { stopReason: "toolUse" }), id: "pose" }]);
	stores.graphStore.upsertSource({ id: "src_notes", filePath: "C:\\Notes\\Kinematics.md", importedAt: new Date().toISOString() });
	idea("n_rate", id, "passage");
	idea("n_note", "src_notes");
	stores.graphStore.appendChain({ id: "arg", premises: ["n_rate"], conclusion: "n_note", createdAt: new Date().toISOString(), provenance: [] });
	const folder = sourceDirectory.change({ action: "create-folder", name: "Physics", parentId: null }).createdFolderId!;
	const inner = sourceDirectory.change({ action: "create-folder", name: "Reading", parentId: folder }).createdFolderId!;
	for (const [source, parentId] of [[id, folder], ["src_notes", inner]] as const) sourceDirectory.change({ action: "move", kind: "source", id: source, parentId });
	sourceDirectory.change({ action: "rename-source", id: "src_notes", name: "Motion" });

	const report = await desktop(), sky = report.sky!, [lesson, notes] = sky.lessons;
	assert.deepEqual(await phone(), report);
	assert.deepEqual(report.folders, { [id]: { subject: folder, path: ["Physics"] }, src_notes: { subject: folder, path: ["Physics", "Reading"] } });
	assert.deepEqual(sky.subjects.map(s => [s.id, s.name, s.lessons]), [[folder, "Physics", [0, 1]]], "the outermost folder is the subject");
	assert.deepEqual(sky.lessons.map(l => [l.id, l.kind, l.title]), [[id, "lesson", "Rates of change"], ["src_notes", "notes", "Motion"]], "an empty chat has no place");
	assert.equal(sky.lessons.some(l => l.id === talk), false);
	assert.deepEqual(lesson!.topics.map(t => [t.title, t.steps.map(s => s.level)]), [["Rates", ["unscored"]], ["Speed", []]]);
	assert.deepEqual(Object.fromEntries(sky.ideas.map(i => [i.id, [sky.lessons[i.lesson]!.id, i.topic]])), { n_rate: [id, 0], n_note: ["src_notes", undefined] });
	assert.equal(sky.links.length, 1);
	assert.ok(Math.hypot(lesson!.x - notes!.x, lesson!.y - notes!.y) >= lesson!.r + notes!.r - 1);
	assert.doesNotMatch(JSON.stringify(sky), /Private/);

	assert.equal((await deleteChatSession(id, "preserve-graph")).ok, true);
	const kept = await desktop();
	assert.deepEqual(kept.sky!.lessons.map(l => [l.id, l.kind, l.title]).toSorted(), [["other", "other", "Other ideas"], ["src_notes", "notes", "Motion"]]);
	assert.equal(kept.sky!.ideas.length, 2);
	assert.equal(kept.sky!.subjects.length, 2);
	assert.deepEqual(Object.keys(kept.folders), ["src_notes"]);
	assert.deepEqual(await phone(), kept);
});
