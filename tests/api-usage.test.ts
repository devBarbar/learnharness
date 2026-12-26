import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addApiTotals, emptyApiTotals, groupUsage, usageAmount, usageDays, usageFolderPaths } from "../src/core/api-usage.ts";
import type { CallUsage } from "../src/core/contracts.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-api-usage-"));
process.env.LH_DATA_DIR = tmp;
process.env.LH_AUTH_FILE = path.join(tmp, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { apiRate, estimateCalls, estimateJob } = await import("../src/server/api-estimate.ts");
const { sessionPricing, usageReport } = await import("../src/server/usage.ts");
const { callCost } = await import("../src/server/pricing.ts");
const { stores } = await import("../src/server/stores.ts");
const { GET } = await import("../app/api/usage/route.ts");
const opus = "claude-code:opus", astra = "chatgpt:gpt-6.3-astra";
const step: CallUsage = Object.freeze({ inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 300, cacheWrite1hTokens: 100, reasoningTokens: 400 });

test("estimates use catalog rates without changing billing or counting reasoning and cache writes twice", () => {
	assert.equal(callCost(step, opus), null);
	assert.equal(callCost(step, astra), null);
	assert.match(apiRate(opus)!.id, /^anthropic:claude-opus-5-[56]$/);
	assert.equal(apiRate(astra)!.id, "openai:gpt-6.3-astra");
	const estimate = estimateCalls(opus, [step]);
	assert.equal(usageAmount(estimate.tokens), 3800);
	assert.ok(Math.abs(usageAmount(estimate.dollars) - 0.0162) < 1e-10);
	assert.equal(estimate.unpriced, 0);
	assert.deepEqual(estimateCalls(astra, [step]), estimateCalls("openai:gpt-6.3-astra", [step]));
});

test("unknown, incomplete and tier-sensitive calls stay visibly partial", () => {
	for (const id of ["custom:opus", "claude-code:missing", "chatgpt:missing", "antigravity:missing"]) {
		const part = estimateCalls(id, [step]);
		assert.equal(part.priced, 0);
		assert.equal(part.unpriced, 1);
		assert.equal(part.tokens.input, 1000);
	}
	const mixed = estimateCalls(opus, [step, { ...step, inputTokens: undefined }, { ...step, cacheWrite1hTokens: undefined }]);
	assert.equal(mixed.unpriced, 2);
	assert.equal(mixed.priced, 1);
	assert.equal(estimateCalls(opus, []).unpriced, 1);
	assert.equal(estimateJob({}).unpriced, 1);
	const big = { ...step, inputTokens: 200_000 };
	const usage = { ...step, model: astra, steps: 2, inputTokens: 400_000 };
	assert.equal(estimateJob({ usage }).unpriced, 1);
	const job = estimateJob({ usage: { ...usage, calls: [big, big] } });
	assert.equal(usageAmount(job.dollars), 2 * callCost(big, "openai:gpt-6.3-astra")!);
	assert.equal(job.tokens.input, 400_000);
});

test("calendar windows include today and cross daylight-saving and year boundaries", () => {
	assert.deepEqual(usageDays("2026-03-30", 3), ["2026-03-28", "2026-03-29", "2026-03-30"]);
	assert.equal(usageDays("2027-01-01", 30)[0], "2026-12-03");
});

test("session, nested folder and daily totals reconcile across separate job, turn and graph logs", async () => {
	const { chatStore, graphStore, jobStore, sourceOrganizationStore } = stores;
	const chat = chatStore.createChat("Test session");
	const at = new Date().toISOString();
	chatStore.saveMessages(chat.id, [{ id: "m", role: "user", content: "private-message", timestamp: 1 }]);
	const turn = { id: "t", model: opus, at, messageId: "m", steps: [step] };
	chatStore.appendTurnUsage(chat.id, turn);
	chatStore.appendTurnUsage(chat.id, turn);
	const stages = { extractor: { model: opus, steps: [step] }, auditor: { model: astra, steps: [step] } };
	const run = { startedAt: 1, durationMs: 1, at, stages };
	chatStore.appendExtractionUsage(chat.id, run);
	graphStore.upsertSource({ id: "notes", importedAt: at, filePath: "/private-directory/study.md", extractions: [run] });
	const job = jobStore.createJob({ chatId: chat.id, kind: "research", toolCallId: "tool", input: "private-job" });
	jobStore.updateJob(job.id, { usage: { model: astra, ...step, steps: 1, calls: [step] } });
	sourceOrganizationStore.write({
		version: 1, placements: { [chat.id]: { folderId: "child" } },
		folders: [{ id: "root", name: "Books", parentId: null, createdAt: at },
			{ id: "child", name: "Physics", parentId: "root", createdAt: at, defaultSources: [{ path: "private-folder", directory: true }] }],
	});
	const file = path.join(tmp, "chats", chat.id + ".json");
	const before = fs.readFileSync(file, "utf8");
	const report = await usageReport(new AbortController().signal);
	assert.equal(report.skipped, 0);
	const paths = usageFolderPaths(report);
	assert.deepEqual(paths.get(chat.id), ["root", "child"]);
	assert.deepEqual(paths.get("notes"), []);
	const groups = groupUsage(report.rows, row => paths.get(row.source)?.[0] ?? "unfiled");
	const total = groups.get("root")!;
	assert.equal(total.priced, 4);
	assert.equal(groups.get("unfiled")!.priced, 2);
	assert.equal(usageAmount(total.tokens), 3800 * 4);
	assert.equal(report.rows.reduce(addApiTotals, emptyApiTotals()).priced, 6);
	const pricing = sessionPricing(chatStore.getChat(chat.id)!);
	assert.equal(pricing.cost, 0);
	assert.equal(pricing.apiEstimate.cost, usageAmount(total.dollars));
	assert.equal(pricing.apiEstimate.unpriced, 0);
	assert.ok(pricing.apiEstimate.graph! > 0 && pricing.apiEstimate.jobs! > 0);
	const response = await GET(new Request("http://localhost/api/usage"));
	assert.equal(response.status, 200);
	assert.match(response.headers.get("cache-control")!, /no-store/);
	assert.doesNotMatch(await response.text(), /private-|toolCallId|messages|messageId/);
	assert.equal(fs.readFileSync(file, "utf8"), before);
});
