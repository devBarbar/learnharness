import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-fs-cache-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("ChatStore stat cache reflects writes, deletes, external edits, and isolates returned messages", async () => {
	const { PATHS } = await import("../config.ts");
	const { chatStore } = await import("../src/store/chats.ts");

	const created = chatStore.createChat("Initial title");
	assert.equal(chatStore.getChat(created.id)?.title, "Initial title");
	assert.equal(chatStore.listChats().length, 1);

	// Mutating the returned messages array must never corrupt the cache.
	const fetched = chatStore.getChat(created.id)!;
	fetched.messages.push({ id: "m_mut", role: "user", content: "hi", timestamp: Date.now() });
	assert.equal(chatStore.getChat(created.id)!.messages.length, 0);

	// Store writes invalidate immediately.
	chatStore.renameChat(created.id, "Renamed title");
	assert.equal(chatStore.getChat(created.id)?.title, "Renamed title");
	assert.equal(chatStore.listChats()[0]?.title, "Renamed title");

	// External direct file overwrite invalidates via nanosecond stat key.
	const file = path.join(PATHS.chats, `${created.id}.json`);
	const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
	raw.title = "External edit";
	fs.writeFileSync(file, JSON.stringify(raw, null, "\t"));
	assert.equal(chatStore.getChat(created.id)?.title, "External edit");
	assert.equal(chatStore.listChats()[0]?.title, "External edit");

	assert.equal(chatStore.deleteChat(created.id), true);
	assert.equal(chatStore.getChat(created.id), null);
	assert.equal(chatStore.listChats().length, 0);
});

test("JobStore indexed cache tracks running, per-chat, updated, and deleted jobs", async () => {
	const { jobStore, listRunningJobs, listAllJobs } = await import("../src/store/jobs.ts");

	const j1 = jobStore.createJob({ kind: "demo", chatId: "chat_a", toolCallId: "tc_1" });
	const j2 = jobStore.createJob({ kind: "visual", chatId: "chat_b", toolCallId: "tc_2" });
	assert.equal(listRunningJobs().length, 2);
	assert.equal(listAllJobs().length, 2);
	assert.equal(jobStore.listJobs("chat_a").length, 1);

	jobStore.updateJob(j1.id, { status: "done" });
	assert.equal(listRunningJobs().map((j) => j.id).join(","), j2.id);
	assert.equal(jobStore.getJob(j1.id)?.status, "done");

	assert.equal(jobStore.deleteJobsForChat("chat_b"), 1);
	assert.equal(listRunningJobs().length, 0);
	assert.equal(jobStore.listJobs("chat_b").length, 0);
});

test("GraphStore stat cache invalidates on append and rewriteLedgers", async () => {
	const { graphStore } = await import("../src/store/graph.ts");

	assert.equal(graphStore.readNodes().length, 0);
	graphStore.appendNode({
		id: "n_1",
		name: "Idea",
		statement: "Statement",
		aliases: [],
		createdAt: new Date().toISOString(),
		provenance: [{ chatId: "chat_1", messageId: "m_1" }],
	});
	assert.equal(graphStore.readNodes().length, 1);

	graphStore.rewriteLedgers({ nodes: [] });
	assert.equal(graphStore.readNodes().length, 0);
});
