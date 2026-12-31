/**
 * The iPad companion notebook: the attachment contract, the model-facing
 * image window, the store's versioning, the access gate, and the full
 * answer path (a changed page rides the next answer exactly once, and the
 * model's continuation sees it as an image).
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { PATHS } from "../config.ts";
import {
	changedPageAttachments,
	isNotebookFileName,
	notebookPageLabel,
	notebookPlaceholder,
	validNotebookAttachments,
	type NotebookAttachment,
	type NotebookRecord,
} from "../src/core/contracts/notebook.ts";
import { parseChatInput, inputAppends } from "../src/core/input-events.ts";
import { newAnswerResult, newThinkingMessage, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { buildAnswer, questionDataFromCall, type QuestionAnswerData } from "../src/core/question-core.ts";
import { companionAuthorized, hashCompanionToken, isRemoteRequest, remotePathAllowed } from "../src/server/companion/access.ts";
import { parseTailscaleStatus, TailscaleError } from "../src/server/companion/tailscale.ts";
import { companionAnswer, companionNameChapter, companionReadPage, companionSavePage, companionState, companionStateFor } from "../src/server/companion/api.ts";
import { subscribe, type ServerEvent } from "../src/core/events.ts";
import {
	companionStatus,
	disableCompanion,
	repairCompanion,
	resetCompanionRuntimeForTests,
	resumeCompanion,
	setCompanionFocus,
	type CompanionServiceDeps,
} from "../src/server/companion/service.ts";
import { companionStore, type CompanionConfig } from "../src/store/companion.ts";
import { mobileInput, mobileSession } from "../src/server/companion/mobile-session.ts";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import { jobStore } from "../src/store/jobs.ts";
import { handleChatRequest } from "../src/server/chat-handler.ts";
import { runningTurn } from "../src/server/turn-runs.ts";
import { chatStore } from "../src/store/chats.ts";
import { notebookStore } from "../src/store/notebooks.ts";
import { nameBox, nameInk, onNameLine, splitName, writtenAtTop, type Measure } from "../components/companion/chapter-name.ts";
import {
	diffStrokes,
	drawStroke,
	eraseAt,
	homePart,
	parseStrokes,
	partStrokes,
	serializeStrokes,
	sheetPictures,
	PAGE_WIDTH,
	PICTURE_MAX_HEIGHT,
	PICTURE_MAX_WIDTH,
	PICTURE_OVERLAP,
	type Stroke,
} from "../components/companion/ink.ts";
import { fitView, homeView, paperView, panBy, tileRange, zoomAt, MIN_ZOOM, TILE } from "../components/companion/sheet.ts";
import type { PiEngine } from "../src/agent/models.ts";

process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

// A real 1×1 PNG (the store validates nothing but size; the API checks magic bytes).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");

const createdChats: string[] = [];
after(() => {
	for (const id of createdChats) {
		try { fs.unlinkSync(path.join(PATHS.chats, `${id}.json`)); } catch { /* gone */ }
		fs.rmSync(path.join(PATHS.data, "notebooks", id), { recursive: true, force: true });
	}
});

function attachment(pageId: string, version: number, pageNumber = 1): NotebookAttachment {
	return { pageId, pageNumber, kind: "ink", version, file: `${pageId}-v${version}.png`, mimeType: "image/png" };
}

describe("notebook contract", () => {
	it("attaches only pages changed since their last send, never blank ones", () => {
		const record: NotebookRecord = {
			chatId: "c",
			pages: [
				{ id: "pg_aaaaaaaa", kind: "ink", version: 3, sentVersion: 3, hasContent: true, ext: "png", updatedAt: "" },
				{ id: "pg_bbbbbbbb", kind: "ink", version: 2, sentVersion: 1, hasContent: true, ext: "png", updatedAt: "" },
				{ id: "pg_cccccccc", kind: "ink", version: 4, sentVersion: 0, hasContent: false, ext: "png", updatedAt: "" },
				{ id: "pg_dddddddd", kind: "photo", version: 1, sentVersion: 0, hasContent: true, ext: "jpg", updatedAt: "" },
			],
		};
		assert.deepEqual(changedPageAttachments(record), [
			{ pageId: "pg_bbbbbbbb", pageNumber: 2, kind: "ink", version: 2, file: "pg_bbbbbbbb-v2.png", mimeType: "image/png" },
			{ pageId: "pg_dddddddd", pageNumber: 4, kind: "photo", version: 1, file: "pg_dddddddd-v1.jpg", mimeType: "image/jpeg" },
		]);
		assert.deepEqual(changedPageAttachments(null), []);
	});

	it("a sheet attaches its one picture like a page, and of several only the changed ones", () => {
		const picture = (n: number, version: number, sentVersion: number) => ({ x: 0, y: n * 4000, width: 3000, height: 4000, file: `pg_sheet001-v${version}-${n}.png`, version, sentVersion });
		const sheet = (pictures: ReturnType<typeof picture>[]): NotebookRecord => ({
			chatId: "c",
			pages: [{ id: "pg_sheet001", kind: "ink", version: 9, sentVersion: 4, hasContent: true, ext: "png", updatedAt: "", parts: [{ col: 0, row: 0 }], pictures }],
		});
		const whole = changedPageAttachments(sheet([picture(1, 9, 4)]));
		assert.deepEqual(whole, [{ pageId: "pg_sheet001", pageNumber: 1, kind: "ink", version: 9, file: "pg_sheet001-v9-1.png", mimeType: "image/png" }]);
		assert.equal(notebookPageLabel(whole[0]!), notebookPageLabel(attachment("pg_sheet001", 9)), "one picture reads like any page");

		const split = changedPageAttachments(sheet([picture(1, 4, 4), picture(2, 7, 4), picture(3, 9, 0)]));
		assert.deepEqual(split, [
			{ pageId: "pg_sheet001", pageNumber: 1, kind: "ink", version: 7, file: "pg_sheet001-v7-2.png", mimeType: "image/png", picture: { index: 2, of: 3 } },
			{ pageId: "pg_sheet001", pageNumber: 1, kind: "ink", version: 9, file: "pg_sheet001-v9-3.png", mimeType: "image/png", picture: { index: 3, of: 3 } },
		]);
		assert.match(notebookPageLabel(split[0]!), /page 1, picture 2 of 3 .* sent as 3 pictures in reading order/);
		assert.match(notebookPlaceholder(split), /notebook page 1 was attached to this answer; the images are omitted/);
		assert.deepEqual(changedPageAttachments(sheet([])), [], "a sheet without pictures sends nothing");
	});

	it("a sheet whose grid parts were its pictures still attaches the changed parts", () => {
		const record: NotebookRecord = {
			chatId: "c",
			pages: [{
				id: "pg_sheet001", kind: "ink", version: 9, sentVersion: 4, hasContent: true, ext: "png", updatedAt: "",
				parts: [
					{ col: 1, row: 1, version: 9, sentVersion: 0 },
					{ col: 0, row: 0, version: 4, sentVersion: 4 },
					{ col: -1, row: 0, version: 7, sentVersion: 4 },
				],
			}],
		};
		assert.deepEqual(changedPageAttachments(record), [
			{ pageId: "pg_sheet001", pageNumber: 1, kind: "ink", version: 7, file: "pg_sheet001-p-1_0-v7.png", mimeType: "image/png", part: { col: -1, row: 0 } },
			{ pageId: "pg_sheet001", pageNumber: 1, kind: "ink", version: 9, file: "pg_sheet001-p1_1-v9.png", mimeType: "image/png", part: { col: 1, row: 1 } },
		]);
		const [first] = changedPageAttachments(record);
		assert.match(notebookPageLabel(first!), /page 1, part column -1 \/ row 0 of an endless sheet .* overlap a little/);
	});

	it("tells the model the chapter, because the picture does not show it", () => {
		const page = { id: "pg_aaaaaaaa", kind: "ink" as const, version: 1, sentVersion: 0, hasContent: true, ext: "png" as const, updatedAt: "" };
		const chapter = { id: "pg_aaaaaaaa", title: "Reibung", color: "Blue" as const, number: 1 };
		const sent = changedPageAttachments({ chatId: "c", pages: [{ ...page, chapter }, { ...page, id: "pg_bbbbbbbb", chapter: { ...chapter, title: "" } }] });
		assert.equal(notebookPageLabel(sent[0]!), 'The learner\'s iPad notebook, chapter "Reibung" — page 1 (handwriting/sketch), new or changed since their last answer:');
		assert.equal(notebookPageLabel(sent[1]!), notebookPageLabel(attachment("pg_bbbbbbbb", 1, 2)), "a chapter without a name is not mentioned");
		assert.deepEqual(validNotebookAttachments(sent), sent);
		assert.deepEqual(validNotebookAttachments([{ ...sent[0], chapter: 5 }]), []);
	});

	it("file names admit no traversal; foreign attachments degrade to omission", () => {
		for (const bad of ["../x.png", "pg_aaaaaaaa-v1.png/..", "pg_aaaaaaaa-v0.png", "pg_aaaaaaaa-v1.gif", "notebook.json", "pg_a-v1.png", "pg_aaaaaaaa-p1-v1.png", "pg_aaaaaaaa-p1_/-v1.png", "pg_aaaaaaaa-p12345_0-v1.png", "pg_aaaaaaaa-v1-0.png", "pg_aaaaaaaa-v1-1000.png", "pg_aaaaaaaa-v1-.png"]) {
			assert.equal(isNotebookFileName(bad), false, bad);
		}
		assert.equal(isNotebookFileName("pg_aaaaaaaa-v12.jpg"), true);
		assert.equal(isNotebookFileName("pg_aaaaaaaa-p-3_12-v4.png"), true);
		assert.equal(isNotebookFileName("pg_aaaaaaaa-v4-12.png"), true);
		assert.deepEqual(validNotebookAttachments([{ ...attachment("pg_aaaaaaaa", 1), picture: { index: 4, of: 3 } }]), []);
		assert.equal(validNotebookAttachments([{ ...attachment("pg_aaaaaaaa", 1), picture: { index: 2, of: 3 } }]).length, 1);
		assert.deepEqual(validNotebookAttachments([{ ...attachment("pg_aaaaaaaa", 1), file: "../../auth.json" }, "junk", null]), []);
		assert.deepEqual(validNotebookAttachments([{ ...attachment("pg_aaaaaaaa", 1), part: { col: 0.5, row: 0 } }]), []);
		assert.equal(validNotebookAttachments([{ ...attachment("pg_aaaaaaaa", 1), part: { col: -2, row: 3 } }]).length, 1);
	});

	it("clients cannot smuggle notebook references into an answer", () => {
		const parsed = parseChatInput({
			type: "answer",
			toolCallId: "call-1",
			answer: { kind: "explain", questionText: "q", dontKnow: false, answers: [], answeredAt: "", notebook: [attachment("pg_aaaaaaaa", 1)], notebookNoVision: true, via: "ipad" },
		});
		assert.equal(parsed.type, "answer");
		const answer = (parsed as { answer: QuestionAnswerData }).answer;
		assert.equal(answer.notebook, undefined);
		assert.equal(answer.notebookNoVision, undefined);
		assert.equal(answer.via, undefined);
	});
});

describe("the model-facing image window", () => {
	const wire = {
		vision: true,
		image: (a: NotebookAttachment) => ({ data: Buffer.from(a.file).toString("base64"), mimeType: a.mimeType }),
	};
	const answerWith = (id: string, attachments: NotebookAttachment[]): LhMessage =>
		newAnswerResult(id, "explain", { kind: "explain", questionText: "q", dontKnow: false, answers: [], answeredAt: "", text: "a", notebook: attachments });

	it("answers carry their pages as labelled images; only the newest three keep images", () => {
		const msgs = [1, 2, 3, 4].map((n) => answerWith(`call-${n}`, [attachment(`pg_page000${n}`, 1, n)]));
		const out = toLlmMessages(msgs, wire);
		const images = out.map((m) => (m.content as Array<{ type: string }>).filter((b) => b.type === "image").length);
		assert.deepEqual(images, [0, 1, 1, 1]);
		const oldest = JSON.stringify(out[0]!.content);
		assert.match(oldest, /omitted here to save context/);
		const newest = out[3]!.content as Array<{ type: string; text?: string; data?: string }>;
		assert.match(newest.find((b) => b.type === "text" && /iPad notebook — page 4/.test(b.text ?? ""))!.text!, /changed since their last answer/);
		assert.equal(newest.find((b) => b.type === "image")!.data, Buffer.from("pg_page0004-v1.png").toString("base64"));
	});

	it("without a resolver or vision, the model gets an honest note instead of images", () => {
		const msg = answerWith("call-1", [attachment("pg_aaaaaaaa", 2)]);
		assert.match(JSON.stringify(toLlmMessages([msg])[0]!.content), /omitted here to save context/);
		assert.match(JSON.stringify(toLlmMessages([msg], { ...wire, vision: false })[0]!.content), /cannot read images/);
		const missing = toLlmMessages([msg], { vision: true, image: () => null })[0]!;
		assert.match(JSON.stringify(missing.content), /no longer available/);
	});

	it("practice thinking carries its pages on the flattened user message", () => {
		const marker = newThinkingMessage("call_p1", "my working", undefined, { attachments: [attachment("pg_aaaaaaaa", 1)], noVision: false, via: "ipad" });
		assert.deepEqual((marker.details as { via?: string }).via, "ipad");
		const [out] = toLlmMessages([marker], wire);
		const blocks = out!.content as Array<{ type: string; text?: string }>;
		assert.equal(out!.role, "user");
		assert.match(blocks[0]!.text!, /my working/);
		assert.equal(blocks.filter((b) => b.type === "image").length, 1);
	});

	it("an answer without changed pages is byte-identical to before", () => {
		const plain = newAnswerResult("call-1", "explain", { kind: "explain", questionText: "q", dontKnow: false, answers: [], answeredAt: "", text: "a" });
		const [out] = toLlmMessages([plain], wire);
		assert.deepEqual(out!.content, plain.content);
	});
});

describe("notebook store", () => {
	it("versions pages, prunes unsent superseded snapshots, keeps sent ones", () => {
		const chat = chatStore.createChat("Test: notebook store");
		createdChats.push(chat.id);
		const dir = path.join(PATHS.data, "notebooks", chat.id);
		notebookStore.savePage(chat.id, { pageId: "pg_storepage", kind: "ink", hasContent: true, image: PNG, ext: "png", strokes: "{}" });
		notebookStore.savePage(chat.id, { pageId: "pg_storepage", kind: "ink", hasContent: true, image: PNG, ext: "png", strokes: "{}" });
		assert.ok(!fs.existsSync(path.join(dir, "pg_storepage-v1.png")), "unsent v1 pruned");
		const [sent] = changedPageAttachments(notebookStore.read(chat.id));
		assert.equal(sent!.version, 2);
		notebookStore.markSent(chat.id, [sent!]);
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)), []);
		notebookStore.savePage(chat.id, { pageId: "pg_storepage", kind: "ink", hasContent: true, image: PNG, ext: "png" });
		assert.ok(fs.existsSync(path.join(dir, "pg_storepage-v2.png")), "a sent snapshot survives later edits");
		assert.equal(changedPageAttachments(notebookStore.read(chat.id))[0]!.version, 3);
		assert.throws(() => notebookStore.readImage(chat.id, "../notebook.json"));
		assert.equal(notebookStore.deletePage(chat.id, "pg_storepage"), true);
		assert.ok(fs.existsSync(path.join(dir, "pg_storepage-v2.png")), "deleting a page keeps what answers referenced");
	});

	it("stores a sheet's strokes part by part and resends only the pictures that changed", () => {
		const chat = chatStore.createChat("Test: notebook sheet");
		createdChats.push(chat.id);
		const dir = path.join(PATHS.data, "notebooks", chat.id);
		const id = "pg_sheetpage";
		const other = Buffer.concat([PNG, Buffer.from([0])]);
		const files = () => fs.readdirSync(dir).filter((f) => f !== "notebook.json").sort();
		const changed = () => changedPageAttachments(notebookStore.read(chat.id)).map((a) => a.file);
		const top = { x: -40, y: -40, width: 3000, height: 4000 };
		const below = { x: -40, y: 4100, width: 3000, height: 900 };

		notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, full: true,
			parts: [{ col: 0, row: 0, strokes: "A" }, { col: 1, row: 0, strokes: "A2" }],
			pictures: [{ ...top, image: PNG }, { ...below, image: PNG }] });
		assert.deepEqual(files(), [`${id}-p0_0.strokes.json`, `${id}-p1_0.strokes.json`, `${id}-v1-1.png`, `${id}-v1-2.png`]);
		assert.deepEqual(changed(), [`${id}-v1-1.png`, `${id}-v1-2.png`]);
		assert.deepEqual(notebookStore.readSheetStrokes(chat.id, id), ["A", "A2"]);

		notebookStore.markSent(chat.id, changedPageAttachments(notebookStore.read(chat.id)));
		let page = notebookStore.read(chat.id)!.pages[0]!;
		assert.equal(page.sentVersion, page.version, "nothing waits: the page reads as sent");

		// The same pictures again (one by its bytes, one named as kept): new strokes are stored, nothing is resent.
		page = notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [{ col: 0, row: 0, strokes: "B" }], pictures: [{ ...top, image: PNG }, { ...below, image: null }] });
		assert.deepEqual(changed(), []);
		assert.equal(page.sentVersion, page.version);
		assert.deepEqual(notebookStore.readSheetStrokes(chat.id, id), ["B", "A2"]);

		// One picture changes: only it is resent, and its sent file stays on disk.
		notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [], pictures: [{ ...top, image: null }, { ...below, image: other }] });
		assert.deepEqual(changed(), [`${id}-v3-2.png`]);
		notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [], pictures: [{ ...top, image: null }, { ...below, height: 950, image: PNG }] });
		assert.deepEqual(changed(), [`${id}-v4-2.png`], "another rectangle is another picture, whatever its bytes");
		assert.ok(!fs.existsSync(path.join(dir, `${id}-v3-2.png`)), "the unsent superseded picture is pruned");
		assert.ok(fs.existsSync(path.join(dir, `${id}-v1-2.png`)), "the sent picture survives");

		// A picture the store does not hold cannot be named as kept; the refused save changes nothing.
		assert.throws(() => notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [{ col: 0, row: 0, strokes: "X" }], pictures: [{ ...top, width: 1, image: null }] }), /picture of this sheet is missing/);
		assert.deepEqual(notebookStore.readSheetStrokes(chat.id, id), ["B", "A2"]);
		assert.equal(notebookStore.read(chat.id)!.pages[0]!.version, 4);

		// An answer sent before the picture was drawn again leaves the new one waiting.
		notebookStore.markSent(chat.id, [{ pageId: id, pageNumber: 1, kind: "ink", version: 3, file: `${id}-v3-2.png`, mimeType: "image/png", picture: { index: 2, of: 2 } }]);
		assert.deepEqual(changed(), [`${id}-v4-2.png`]);

		// A part erased blank leaves the sheet, and so does the picture of its ink.
		page = notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [{ col: 1, row: 0, strokes: null }], pictures: [{ ...top, image: null }] });
		assert.deepEqual(page.parts, [{ col: 0, row: 0 }]);
		assert.equal(page.pictures!.length, 1);
		assert.equal(page.sentVersion, page.version);
		assert.deepEqual(files(), [`${id}-p0_0.strokes.json`, `${id}-v1-1.png`, `${id}-v1-2.png`]);

		// A full save drops every part it does not name. A redrawn picture never reuses a sent file name.
		page = notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, full: true, parts: [{ col: 2, row: 0, strokes: "E" }], pictures: [{ ...top, image: other }] });
		assert.deepEqual(page.parts, [{ col: 2, row: 0 }]);
		assert.deepEqual(changed(), [`${id}-v6-1.png`]);
		assert.deepEqual(files(), [`${id}-p2_0.strokes.json`, `${id}-v1-1.png`, `${id}-v1-2.png`, `${id}-v6-1.png`]);

		assert.throws(() => notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [{ col: 10000, row: 0, strokes: "x" }], pictures: [] }), /Invalid sheet part/);
		assert.throws(() => notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [], pictures: [{ ...top, width: 0.5, image: PNG }] }), /Invalid sheet picture/);
		assert.throws(() => notebookStore.savePage(chat.id, { pageId: id, kind: "ink", hasContent: true, image: PNG, ext: "png" }), /was updated/);
		assert.equal(notebookStore.deletePage(chat.id, id), true);
		assert.deepEqual(files(), [`${id}-v1-1.png`, `${id}-v1-2.png`], "deleting keeps only what answers referenced");
	});

	it("keeps only one page, and what answers referenced", () => {
		const chat = chatStore.createChat("Test: notebook keep last page");
		createdChats.push(chat.id);
		const dir = path.join(PATHS.data, "notebooks", chat.id);
		const sheet = { x: 0, y: 0, width: 100, height: 100 };
		notebookStore.savePage(chat.id, { pageId: "pg_photopage", kind: "photo", hasContent: true, image: PNG, ext: "jpg" });
		notebookStore.saveSheet(chat.id, { pageId: "pg_sentsheet", hasContent: true, full: true, parts: [{ col: 0, row: 0, strokes: "A" }], pictures: [{ ...sheet, image: PNG }] });
		notebookStore.markSent(chat.id, changedPageAttachments(notebookStore.read(chat.id)).filter((a) => a.pageId === "pg_sentsheet"));
		notebookStore.saveSheet(chat.id, { pageId: "pg_lastsheet", hasContent: true, full: true, parts: [{ col: 0, row: 0, strokes: "B" }], pictures: [{ ...sheet, image: PNG }] });

		assert.throws(() => notebookStore.deletePagesExcept(chat.id, "../x"), /Invalid page id/);
		assert.equal(notebookStore.deletePagesExcept(chat.id, "pg_lastsheet"), 2);
		assert.deepEqual(notebookStore.read(chat.id)!.pages.map((p) => p.id), ["pg_lastsheet"]);
		assert.deepEqual(fs.readdirSync(dir).filter((f) => f !== "notebook.json").sort(),
			["pg_lastsheet-p0_0.strokes.json", "pg_lastsheet-v1-1.png", "pg_sentsheet-v1-1.png"]);
		assert.equal(notebookStore.deletePagesExcept(chat.id, "pg_lastsheet"), 0);
		// A last page not saved yet: every stored page goes.
		assert.equal(notebookStore.deletePagesExcept(chat.id, "pg_unsavedpg"), 1);
		assert.deepEqual(notebookStore.read(chat.id)!.pages, []);
	});

	it("turns a pre-sheet page into a sheet only on a full save", () => {
		const chat = chatStore.createChat("Test: notebook sheet conversion");
		createdChats.push(chat.id);
		const dir = path.join(PATHS.data, "notebooks", chat.id);
		const id = "pg_oldpage01";
		const whole = { x: 0, y: 0, width: 1600, height: 2200, image: PNG };
		notebookStore.savePage(chat.id, { pageId: id, kind: "ink", hasContent: true, image: PNG, ext: "png", strokes: "old" });
		notebookStore.markSent(chat.id, changedPageAttachments(notebookStore.read(chat.id)));
		notebookStore.savePage(chat.id, { pageId: id, kind: "ink", hasContent: true, image: PNG, ext: "png", strokes: "old" });
		assert.equal(notebookStore.readStrokes(chat.id, id), "old");

		assert.throws(() => notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [{ col: 0, row: 0, strokes: "new" }], pictures: [whole] }), /was updated/);
		assert.equal(notebookStore.readStrokes(chat.id, id), "old", "a refused save touches nothing");

		const page = notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, full: true, parts: [{ col: 0, row: 0, strokes: "new" }], pictures: [whole] });
		assert.deepEqual(page.parts, [{ col: 0, row: 0 }]);
		assert.equal(notebookStore.readStrokes(chat.id, id), null);
		assert.deepEqual(notebookStore.readSheetStrokes(chat.id, id), ["new"]);
		assert.ok(fs.existsSync(path.join(dir, `${id}-v1.png`)), "the picture an answer carried stays");
		assert.ok(!fs.existsSync(path.join(dir, `${id}-v2.png`)), "the unsent whole-page picture goes");
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)).map((a) => a.file), [`${id}-v3-1.png`]);
	});

	it("a sheet whose grid parts were its pictures gets pictures on its next save", () => {
		const chat = chatStore.createChat("Test: notebook grid sheet conversion");
		createdChats.push(chat.id);
		const dir = path.join(PATHS.data, "notebooks", chat.id);
		const id = "pg_gridpage1";
		// As the notebook of 2026-12-08 left it: two parts, one sent, one waiting.
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "notebook.json"), JSON.stringify({ chatId: chat.id, pages: [{
			id, kind: "ink", version: 5, sentVersion: 3, hasContent: true, ext: "png", updatedAt: "",
			parts: [{ col: 0, row: 0, version: 3, sentVersion: 3 }, { col: 1, row: 0, version: 5, sentVersion: 0 }],
		}] }));
		fs.writeFileSync(path.join(dir, `${id}-p0_0-v3.png`), PNG);
		fs.writeFileSync(path.join(dir, `${id}-p1_0-v5.png`), PNG);
		fs.writeFileSync(path.join(dir, `${id}-p0_0.strokes.json`), "left");
		fs.writeFileSync(path.join(dir, `${id}-p1_0.strokes.json`), "right");
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)).map((a) => a.file), [`${id}-p1_0-v5.png`]);

		// A stroke lands in part 0/0: only that part's strokes travel, and the whole sheet as one picture.
		const page = notebookStore.saveSheet(chat.id, { pageId: id, hasContent: true, parts: [{ col: 0, row: 0, strokes: "left+" }], pictures: [{ x: 0, y: 0, width: 2400, height: 900, image: PNG }] });
		assert.deepEqual(page.parts, [{ col: 0, row: 0 }, { col: 1, row: 0 }]);
		assert.deepEqual(notebookStore.readSheetStrokes(chat.id, id), ["left+", "right"]);
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)), [{ pageId: id, pageNumber: 1, kind: "ink", version: 6, file: `${id}-v6-1.png`, mimeType: "image/png" }]);
		assert.ok(fs.existsSync(path.join(dir, `${id}-p0_0-v3.png`)), "the part an answer carried stays");
		assert.ok(!fs.existsSync(path.join(dir, `${id}-p1_0-v5.png`)), "the part that was never sent goes");
	});
});

describe("companion access gate", () => {
	const token = "t".repeat(43);
	const config = { enabled: true, tokenHash: hashCompanionToken(token), ownerLogin: "Owner@github" };
	const h = (init: Record<string, string>) => new Headers(init);

	it("Next's own loopback x-forwarded stamps stay local; tailnet traffic is remote", () => {
		assert.equal(isRemoteRequest(h({ host: "127.0.0.1:3100", "x-forwarded-for": "::ffff:127.0.0.1", "x-forwarded-host": "127.0.0.1:3100" })), false);
		assert.equal(isRemoteRequest(h({ host: "localhost:3000" })), false);
		assert.equal(isRemoteRequest(new Headers(), "localhost:3000"), false);
		assert.equal(isRemoteRequest(h({ host: "desktop.tail1.ts.net:8443" })), true);
		assert.equal(isRemoteRequest(h({ host: "127.0.0.1:3100", "x-forwarded-for": "100.107.140.48, 127.0.0.1" })), true);
		assert.equal(isRemoteRequest(h({ host: "127.0.0.1:3100", "tailscale-user-login": "owner@github" })), true);
		assert.equal(isRemoteRequest(h({ host: "192.168.1.20:3000" })), true);
	});

	it("remote callers reach only the companion surface", () => {
		for (const p of ["/companion", "/_next/static/x.js", "/api/companion/state", "/api/companion/page"]) assert.ok(remotePathAllowed(p), p);
		for (const p of ["/", "/chat/abc", "/settings", "/api/settings", "/api/chat", "/api/companion/admin/disable", "/api/events"]) assert.ok(!remotePathAllowed(p), p);
	});

	it("needs the switch, the token, and (remotely) the owner's Tailscale login", () => {
		const ok = { "x-learnharness-companion": token, "tailscale-user-login": "owner@GitHub" };
		assert.equal(companionAuthorized(h(ok), config, true), true);
		assert.equal(companionAuthorized(h({ ...ok, "tailscale-user-login": "someone-else@github" }), config, true), false);
		assert.equal(companionAuthorized(h({ "x-learnharness-companion": token }), config, true), false);
		assert.equal(companionAuthorized(h({ "x-learnharness-companion": token }), config, false), true);
		assert.equal(companionAuthorized(h({ ...ok, "x-learnharness-companion": "u".repeat(43) }), config, true), false);
		assert.equal(companionAuthorized(h(ok), { ...config, enabled: false }, true), false);
	});

	it("reads Tailscale's identity from status --json", () => {
		const id = parseTailscaleStatus(JSON.stringify({
			BackendState: "Running",
			Self: { DNSName: "desktop-1.tail945cf5.ts.net.", UserID: 7 },
			User: { "7": { LoginName: "owner@github" } },
		}));
		assert.deepEqual(id, { dnsName: "desktop-1.tail945cf5.ts.net", ownerLogin: "owner@github" });
		assert.throws(() => parseTailscaleStatus(JSON.stringify({ BackendState: "Stopped" })), /not connected/);
	});
});

describe("ink model", () => {
	const stroke = (y: number): Stroke => ({ tool: "pen", color: "#000", width: 5, points: [[10, y, 0.5], [200, y, 0.6]] });

	it("round-trips strokes and erases whole strokes the eraser touches", () => {
		const strokes = [stroke(100), stroke(400)];
		assert.deepEqual(parseStrokes(serializeStrokes(strokes)), strokes);
		assert.deepEqual(parseStrokes("not json"), []);
		const kept = eraseAt(strokes, 100, 102, 10);
		assert.deepEqual(kept, [strokes[1]]);
		assert.equal(eraseAt(strokes, 900, 900, 10), strokes, "untouched → same array (no spurious save)");
	});

	it("draws a dot where the pen only touched the page", () => {
		const calls: string[] = [];
		const ctx = new Proxy({}, { get: (_, name) => () => calls.push(String(name)), set: () => true }) as CanvasRenderingContext2D;
		drawStroke(ctx, { tool: "pen", color: "#000", width: 5, points: [[10, 10, 0.1], [10, 10, 0.4], [10, 10, 0]] });
		assert.ok(calls.includes("arc"), "a line between equal points would draw nothing");
	});

	it("drops strokes it cannot draw", () => {
		const good = stroke(100);
		assert.deepEqual(parseStrokes(JSON.stringify({ strokes: [good, { ...good, points: [] }, { ...good, points: [[1, null, 0]] }, { ...good, tool: "brush" }] })), [good]);
	});

	it("tells what changed between two stroke lists", () => {
		const [a, b, c, d] = [stroke(1), stroke(2), stroke(3), stroke(4)];
		assert.deepEqual(diffStrokes([a, b], [a, b, c]), { added: [c], removed: [] });
		assert.deepEqual(diffStrokes([a, b, c], [a, c]), { added: [], removed: [b] });
		assert.deepEqual(diffStrokes([a, b], [a, c, d]), { added: [c, d], removed: [b] });
		assert.deepEqual(diffStrokes([a], [a]), { added: [], removed: [] });
	});

	it("stores a stroke with the part its first point lies in", () => {
		const at = (x: number, y: number): Stroke => ({ tool: "pen", color: "#000", width: 5, points: [[x, y, 0.5], [x + 100, y + 50, 0.5]] });
		assert.deepEqual(homePart(at(600, 800)), { col: 0, row: 0 });
		assert.deepEqual(homePart(at(-900, -1200)), { col: -1, row: -1 });
		const edge = at(PAGE_WIDTH - 50, 800);
		assert.deepEqual(partStrokes([edge], 0, 0), [edge]);
		assert.deepEqual(partStrokes([edge], 1, 0), []);
	});

	describe("the pictures of a sheet", () => {
		const line = (x0: number, x1: number, y: number): Stroke => ({ tool: "pen", color: "#000", width: 5, points: [[x0, y, 0.5], [x1, y, 0.5]] });
		/** Lines of writing, one every 200 units from `from` up to `to`. */
		const lines = (from: number, to: number, x0 = 100, x1 = 1500): Stroke[] => {
			const out: Stroke[] = [];
			for (let y = from; y <= to; y += 200) out.push(line(x0, x1, y));
			return out;
		};

		it("is one picture of all the ink, wherever it lies on the old page grid", () => {
			assert.deepEqual(sheetPictures([]), []);
			assert.deepEqual(sheetPictures([line(200, 900, 1000)]), [{ x0: 155, y0: 880, x1: 945, y1: 1120 }], "padded, and at least 240 tall");
			// Ink on both sides of every old border, as on the sheet that was cut to pieces.
			const sheet = [line(-300, 2400, -400), line(-300, 2400, 2600), ...lines(0, 2200)];
			assert.deepEqual(sheetPictures(sheet), [{ x0: -345, y0: -445, x1: 2445, y1: 2645 }]);
			// Up to the limits it stays one picture.
			assert.equal(sheetPictures([line(0, PICTURE_MAX_WIDTH - 10, 0), line(0, 100, PICTURE_MAX_HEIGHT - 10)]).length, 1);
		});

		it("cuts a tall sheet into rows through blank paper, never through a line", () => {
			const sheet = lines(0, 6000);
			const pictures = sheetPictures(sheet);
			assert.equal(pictures.length, 2);
			// The cut lies in the gap below the last line that fits: every line is whole in exactly one picture.
			for (const s of sheet) {
				const y = s.points[0]![1];
				assert.equal(pictures.filter((p) => p.y0 < y - 5 && p.y1 > y + 5).length, 1, `line at ${y}`);
			}
			assert.ok(pictures[0]!.y1 - pictures[0]!.y0 <= PICTURE_MAX_HEIGHT + 80);
			assert.ok(pictures[0]!.y1 <= pictures[1]!.y0, "no overlap is needed at a clean cut");
			// Writing added below leaves the first picture as it was.
			assert.deepEqual(sheetPictures([...sheet, ...lines(6200, 7000)])[0], pictures[0]);
		});

		it("cuts a wide row into columns, and repeats a strip where ink leaves no gap", () => {
			const words = [line(0, 1400, 0), line(1700, 3000, 0), line(3300, 4500, 0)];
			const columns = sheetPictures(words);
			assert.equal(columns.length, 2);
			assert.ok(columns[0]!.x1 <= 3165 && columns[1]!.x0 >= 3135, "cut in the gap between the second and third word");
			// The widest gap is taken, not the last: a letter is not split off its word.
			const letter = sheetPictures([line(0, 2000, 0), line(2300, 2900, 0), line(2920, 3100, 0), line(3120, 4500, 0)]);
			assert.deepEqual(letter.map((p) => [p.x0, p.x1]), [[-45, 2045], [2255, 4545]]);

			// One unbroken line wider than a picture: the cut is forced, the next picture repeats the strip.
			const long = sheetPictures([line(0, 5000, 0)]);
			assert.equal(long.length, 2);
			assert.equal(long[0]!.x1 - long[1]!.x0, PICTURE_OVERLAP);
			assert.ok(long[0]!.x1 - long[0]!.x0 <= PICTURE_MAX_WIDTH + 40);
		});
	});
});

describe("the sheet's view", () => {
	it("opens on part 0/0 and drags by screen pixels", () => {
		const home = homeView(1024, 0.64);
		assert.deepEqual(home, { k: 0.64, x: 0, y: 0 });
		assert.equal(homeView(2000, 0.875).x, -(2000 / 0.875 - PAGE_WIDTH) / 2, "centred on a wide screen");
		assert.deepEqual(panBy(home, -64, 32), { k: 0.64, x: 100, y: -50 });
	});

	it("zooms about the fingers and stops at the limits", () => {
		const view = { k: 1, x: 100, y: 200 };
		const zoomed = zoomAt(view, 300, 400, 2, 0.25, 3);
		assert.equal(zoomed.k, 2);
		// The sheet point under (300, 400) is still under it.
		assert.equal(zoomed.x + 300 / zoomed.k, view.x + 300 / view.k);
		assert.equal(zoomed.y + 400 / zoomed.k, view.y + 400 / view.k);
		assert.equal(zoomAt(view, 0, 0, 100, 0.25, 3).k, 3);
		assert.equal(zoomAt(view, 0, 0, 0.001, 0.25, 3).k, 0.25);
	});

	it("fits all the ink on screen, never closer than 100%", () => {
		const small = fitView({ x0: 0, y0: 0, x1: 100, y1: 100 }, 1000, 800, 0.5);
		assert.equal(small.k, 0.5);
		assert.equal(small.x + 1000 / small.k / 2, 50, "centred");
		const wide = fitView({ x0: -4000, y0: 0, x1: 4000, y1: 1000 }, 1000, 800, 0.5);
		assert.ok(wide.k < 0.5 && wide.k >= 0.5 * MIN_ZOOM);
		assert.ok(wide.x <= -4000 && wide.x + 1000 / wide.k >= 4000, "the whole width is visible");
		assert.equal(fitView({ x0: -90000, y0: 0, x1: 90000, y1: 10 }, 1000, 800, 0.5).k, 0.5 * MIN_ZOOM);
	});

	it("covers the screen with tiles", () => {
		const range = tileRange({ k: 1, x: 0, y: 0 }, 1, 1024, 768);
		assert.deepEqual(range, { i0: -1, i1: 2, j0: -1, j1: 1 });
		// Mid-pinch at half size, the same tiles reach twice as far.
		const out = tileRange({ k: 0.5, x: 0, y: 0 }, 1, 1024, 768);
		assert.equal(out.i1, Math.floor((2048 + 128) / TILE));
	});
});

// ─── the answer path, end to end (scripted model) ──────────────────────────

const EXPLAIN_INPUT = {
	question: "Explain why Mercury is hard to observe.",
	correctAnswer: "It never strays far from the Sun in our sky.",
	nodeId: "planet-order",
	type: "check",
};

function scripted(steps: (seen: unknown[][]) => FauxResponseStep[]): { engine: PiEngine; seen: unknown[][] } {
	const seen: unknown[][] = [];
	const faux = createFauxCore({});
	faux.setResponses(steps(seen));
	return { engine: { model: faux.getModel(), streamFn: faux.streamSimple }, seen };
}

async function turn(chatId: string, input: unknown, engine: PiEngine): Promise<void> {
	// Free recall armed (the explain mechanic), exactly as chat-flow does.
	const tools = createTeacherTools({ chatId, chatStore, jobStore, spawn: () => {} }, { explain: true });
	const ack = await handleChatRequest(
		new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ chatId, input }) }),
		(opts) => createTeacherAgent(undefined, { engine, messages: opts.messages, tools, notebookImage: opts.notebookImage }),
	);
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
}

describe("answers carry the changed notebook pages", () => {
	it("resumes a desktop question on the phone and persists the reply back to the same session", async () => {
		const { engine } = scripted(() => [
			() => fauxAssistantMessage([fauxToolCall("explain", EXPLAIN_INPUT, { id: "phone" })], { stopReason: "toolUse" }),
			() => fauxAssistantMessage([fauxText("Exactly.")]),
		]);
		const chat = chatStore.createChat("Test: mobile handoff");
		createdChats.push(chat.id);
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveTree(chat.id, { nodes: [{ id: "planet-order", title: "Planet order" }], edges: [], version: 1 });
		await turn(chat.id, { type: "text", text: "teach me" }, engine);
		const desktop = chatStore.getChat(chat.id)!;
		const screen = mobileSession(desktop);
		const request = { action: "answer", target: screen.question?.id, text: "Near the Sun.", revision: screen.revision };
		const input = mobileInput(desktop, request);
		assert.ok(input);
		await turn(chat.id, input, engine);
		const updated = chatStore.getChat(chat.id)!;
		assert.equal(mobileInput(updated, request), undefined);
		assert.equal(companionStateFor(chat.id).prompt, null);
		const history = mobileSession(updated).items;
		assert.ok(history.some(item => item.role === "user" && item.text === request.text));
		assert.ok(history.some(item => item.role === "assistant" && item.text === "Exactly."));
	});

	it("a changed page rides the next answer once, as an image the model sees", async () => {
		const { engine, seen } = scripted((s) => [
			(ctx) => { s.push(ctx.messages.map((m) => m.content)); return fauxAssistantMessage([fauxToolCall("explain", EXPLAIN_INPUT, { id: "call-1" })], { stopReason: "toolUse" }); },
			(ctx) => { s.push(ctx.messages.map((m) => m.content)); return fauxAssistantMessage([fauxToolCall("explain", { ...EXPLAIN_INPUT, question: "And Venus?" }, { id: "call-2" })], { stopReason: "toolUse" }); },
			(ctx) => { s.push(ctx.messages.map((m) => m.content)); return fauxAssistantMessage([fauxText("Good.")]); },
		]);
		const chat = chatStore.createChat("Test: notebook answers");
		createdChats.push(chat.id);
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveTree(chat.id, { nodes: [{ id: "planet-order", title: "Planet order" }], edges: [], version: 1 });

		await turn(chat.id, { type: "text", text: "teach me" }, engine);
		notebookStore.savePage(chat.id, { pageId: "pg_mindmap01", kind: "ink", hasContent: true, image: PNG, ext: "png", strokes: "{}" });

		// The iPad's view of the pending question: free-form → answerable there.
		const state = companionStateFor(chat.id);
		assert.deepEqual(state.prompt && { type: state.prompt.type, freeForm: (state.prompt as { freeForm: boolean }).freeForm }, { type: "question", freeForm: true });
		assert.equal(state.pages[0]!.version, 1);

		// Answer from the desktop: the page attaches and is marked sent.
		const qd = questionDataFromCall("explain", "call-1", EXPLAIN_INPUT as never);
		await turn(chat.id, { type: "answer", toolCallId: "call-1", answer: buildAnswer(qd, { text: "It hugs the Sun." }, "explain") }, engine);
		const saved = chatStore.getChat(chat.id)!;
		const result = saved.messages.find((m) => m.role === "toolResult" && (m as { toolCallId?: string }).toolCallId === "call-1")!;
		const details = (result as { details: QuestionAnswerData }).details;
		assert.deepEqual(details.notebook?.map((a) => a.file), ["pg_mindmap01-v1.png"]);
		assert.equal(details.notebookNoVision, undefined, "the pinned model reads images");
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)), [], "marked sent");

		// The model's continuation saw the page as an image block.
		const second = JSON.stringify(seen[1]);
		assert.match(second, /"type":"image"/);
		assert.match(second, /iPad notebook — page 1/);

		// Nothing changed since → the next answer carries no pages.
		const qd2 = questionDataFromCall("explain", "call-2", { ...EXPLAIN_INPUT, question: "And Venus?" } as never);
		await turn(chat.id, { type: "answer", toolCallId: "call-2", answer: buildAnswer(qd2, { text: "Also inner." }, "explain") }, engine);
		const result2 = chatStore.getChat(chat.id)!.messages.find((m) => m.role === "toolResult" && (m as { toolCallId?: string }).toolCallId === "call-2")!;
		assert.equal((result2 as { details: QuestionAnswerData }).details.notebook, undefined);
	});

	it("inputAppends stamps nothing when no page changed", () => {
		const record = { messages: [] as LhMessage[] };
		assert.throws(() => inputAppends(record, { type: "answer", toolCallId: "x", answer: {} as QuestionAnswerData }, { attachments: [], noVision: false }));
	});

	it("the iPad answer route refuses what belongs on the desktop", async () => {
		const chat = chatStore.createChat("Test: companion answer refusals");
		createdChats.push(chat.id);
		setCompanionFocus(chat.id, Date.now());
		const post = (body: unknown) => companionAnswer(new Request("http://localhost/api/companion/answer", { method: "POST", headers: { host: "localhost" }, body: JSON.stringify(body) }));
		assert.equal((await post({ chatId: chat.id, target: "call-1", text: "" })).status, 400);
		const stale = await post({ chatId: chat.id, target: "call-1", text: "hi" });
		assert.equal(stale.status, 409);
		assert.match((await stale.json() as { error: string }).error, /already answered/);
		setCompanionFocus(null, Date.now() + 1);
	});
});

describe("companion Tailscale serve sync", () => {
	function makeDeps(initial: CompanionConfig, port: number) {
		let config: CompanionConfig = { ...initial };
		let connected = false;
		const servedPorts: number[] = [];
		const deps: CompanionServiceDeps = {
			readConfig: () => ({ ...config }),
			writeConfig: (next) => { config = { ...next }; },
			localPort: () => port,
			tailscaleBinary: () => "/usr/bin/tailscale",
			tailscaleIdentity: async () => {
				if (!connected) throw new TailscaleError("Tailscale is not connected. Open Tailscale and sign in, then try again.");
				return { dnsName: "desktop-1.tail945cf5.ts.net", ownerLogin: "owner@github" };
			},
			startTailscaleServe: async (p) => { servedPorts.push(p); },
			stopTailscaleServe: async () => {},
			retryDelaysMs: [15],
		};
		return {
			deps,
			servedPorts,
			getConfig: () => config,
			setConnected: (v: boolean) => { connected = v; },
		};
	}

	const enabledConfig: CompanionConfig = {
		enabled: true,
		tokenHash: hashCompanionToken("a".repeat(43)),
		ownerLogin: "owner@github",
		url: "https://desktop-1.tail945cf5.ts.net:8443/companion",
		pairedAt: "2026-12-05T00:00:00.000Z",
	};

	it("repairCompanion re-points tailscale serve to the current port and refuses to mint a QR when Tailscale is down", async () => {
		resetCompanionRuntimeForTests();
		const env = makeDeps(enabledConfig, 56912);
		const originalHash = env.getConfig().tokenHash;

		await assert.rejects(() => repairCompanion(env.deps), /Tailscale is not connected/);
		assert.equal(env.getConfig().tokenHash, originalHash, "failed repair keeps existing token");
		assert.deepEqual(env.servedPorts, []);

		env.setConnected(true);
		const status = await repairCompanion(env.deps);
		assert.deepEqual(env.servedPorts, [56912]);
		assert.equal(status.serveError, null);
		assert.ok(status.pairing?.link.startsWith("https://desktop-1.tail945cf5.ts.net:8443/companion#k="));
		assert.notEqual(env.getConfig().tokenHash, originalHash);
		resetCompanionRuntimeForTests();
	});

	it("companionStatus reports serveError when Tailscale is down and self-heals once it reconnects", async () => {
		resetCompanionRuntimeForTests();
		const env = makeDeps(enabledConfig, 56912);

		const offline = await companionStatus(env.deps);
		assert.match(offline.serveError ?? "", /Tailscale is not connected/);
		assert.deepEqual(env.servedPorts, []);

		env.setConnected(true);
		const recovered = await companionStatus(env.deps);
		assert.equal(recovered.serveError, null);
		assert.deepEqual(env.servedPorts, [56912]);

		// Already synced to 56912: subsequent status polls do not shell out again.
		const steady = await companionStatus(env.deps);
		assert.equal(steady.serveError, null);
		assert.deepEqual(env.servedPorts, [56912]);
		resetCompanionRuntimeForTests();
	});

	it("resumeCompanion retries after a boot failure until Tailscale comes up", async () => {
		resetCompanionRuntimeForTests();
		const env = makeDeps(enabledConfig, 56912);

		await resumeCompanion(env.deps);
		assert.deepEqual(env.servedPorts, []);

		env.setConnected(true);
		await new Promise((r) => setTimeout(r, 60));
		assert.deepEqual(env.servedPorts, [56912]);

		await disableCompanion(env.deps);
		resetCompanionRuntimeForTests();
	});

	it("startTailscaleServe and stopTailscaleServe are no-ops when LH_DISABLE_TAILSCALE=1", async () => {
		const prev = process.env.LH_DISABLE_TAILSCALE;
		process.env.LH_DISABLE_TAILSCALE = "1";
		try {
			const { startTailscaleServe, stopTailscaleServe } = await import("../src/server/companion/tailscale.ts");
			await startTailscaleServe(3180);
			await stopTailscaleServe();
		} finally {
			if (prev === undefined) delete process.env.LH_DISABLE_TAILSCALE;
			else process.env.LH_DISABLE_TAILSCALE = prev;
		}
	});

	it("the app's notebook follows the open lesson, Safari follows focus, and stale ink cannot overwrite a newer page", async t => {
		const app = chatStore.createChat("App notebook");
		const desktop = chatStore.createChat("Desktop notebook");
		createdChats.push(app.id, desktop.id);
		const token = "m".repeat(43);
		t.mock.method(companionStore, "readConfig", () => ({
			enabled: true, ownerLogin: "owner", mobileHashes: [hashCompanionToken(token)],
		}));
		setCompanionFocus(desktop.id, Date.now());
		t.after(() => resetCompanionRuntimeForTests());
		const root = "https://desktop.ts.net/api/companion/";
		const headers = { "tailscale-user-login": "owner", "x-learnharness-mobile": token, "x-learnharness-lesson": app.id };
		const state = async (h: Record<string, string>) => companionState(new Request(root + "state", { headers: h }));
		assert.equal((await (await state(headers)).json()).chatId, app.id);
		assert.equal((await (await state({ "tailscale-user-login": "owner" })).json()).chatId, desktop.id);
		assert.equal((await state({ ...headers, "tailscale-user-login": "other" })).status, 403);
		assert.equal((await state({ ...headers, "x-learnharness-lesson": "../elsewhere" })).status, 403);
		assert.equal((await companionAnswer(new Request(root + "answer", { method: "POST", headers, body: "{}" }))).status, 403);
		const put = (chatId: string, baseVersion: number) => companionSavePage(new Request(root + "page", {
			method: "PUT", headers, body: JSON.stringify({ chatId, baseVersion, pageId: "pg_write001", kind: "ink",
				full: true, parts: [{ col: 0, row: 0, strokes: "ink" }], pictures: [
					{ x: 0, y: 0, width: 800, height: 900, image: "data:image/png;base64," + PNG.toString("base64") },
				] }),
		}));
		assert.equal((await put(desktop.id, 0)).status, 409);
		assert.equal((await put(app.id, 0)).status, 200);
		assert.equal((await put(app.id, 0)).status, 409);
		assert.equal((await put(app.id, 1)).status, 200);
		assert.equal(companionStateFor(app.id).pages[0]?.version, 2);
		assert.deepEqual(companionStateFor(desktop.id).pages, []);
		const name = (chatId: string, h: Record<string, string>) => companionNameChapter(new Request(root + "chapter", {
			method: "PUT", headers: h, body: JSON.stringify({ chatId, pageId: "pg_write001", chapter: { title: "Ink", color: "Blue" } }),
		}));
		assert.equal((await name(app.id, { ...headers, "tailscale-user-login": "other" })).status, 403);
		assert.equal((await name(desktop.id, headers)).status, 409);
		assert.equal((await name(app.id, headers)).status, 400, "a page from before the book has no chapter");
	});

	it("companionSavePage stores a sheet's parts and pictures and reads the strokes back", async () => {
		const chat = chatStore.createChat("Notebook sheet route test");
		createdChats.push(chat.id);
		const image = `data:image/png;base64,${PNG.toString("base64")}`;
		const whole = { x: -40, y: -40, width: 1700, height: 3000 };
		const put = (body: unknown) => companionSavePage(new Request("http://localhost:3000/api/companion/page", { method: "PUT", body: JSON.stringify({ chatId: chat.id, pageId: "pg_route001", kind: "ink", hasContent: true, ...body as object }) }));

		const saved = await put({ full: true, parts: [{ col: 0, row: 0, strokes: "{\"v\":1}" }, { col: 0, row: 1, strokes: null }], pictures: [{ ...whole, image }] });
		assert.equal(saved.status, 200, await saved.clone().text());
		const { page } = await saved.json() as { page: { version: number; parts: unknown[]; pictures: Array<{ file: string }> } };
		assert.deepEqual(page.parts, [{ col: 0, row: 0 }]);
		assert.deepEqual(page.pictures.map((p) => p.file), ["pg_route001-v1-1.png"]);
		assert.equal(companionStateFor(chat.id).pages[0]!.sheet, true);

		const read = await companionReadPage(new Request(`http://localhost:3000/api/companion/page?chatId=${chat.id}&pageId=pg_route001`));
		assert.deepEqual(await read.json(), { strokes: null, parts: ["{\"v\":1}"] });
		assert.equal((await put({ parts: [], pictures: [{ ...whole, image: null }] })).status, 200, "a kept picture travels without its bytes");

		for (const body of [
			{ parts: [{ col: 0.5, row: 0, strokes: null }], pictures: [] },
			{ parts: [null], pictures: [] },
			{ parts: [], pictures: [{ ...whole }] },
			{ parts: [], pictures: [{ ...whole, x: "0", image }] },
			{ parts: [], pictures: [{ ...whole, image: "data:image/jpeg;base64,/9j/4AAQ" }] },
			{ parts: [], pictures: [{ ...whole, width: 1, image: null }] },
		]) {
			assert.equal((await put(body)).status, 400, JSON.stringify(body));
		}
		const old = await put({ parts: [{ col: 0, row: 0, image, strokes: null }] });
		assert.equal(old.status, 400);
		assert.match(await old.text(), /Close it on the iPad and open it again/, "an iPad still sending grid parts is told to reload");
		assert.equal((await put({ image })).status, 400, "the pre-sheet whole-page save is refused on a sheet");
	});

	it("companionSavePage emits notebook-changed for the saved chat", async () => {
		const chat = chatStore.createChat("Notebook event test");
		createdChats.push(chat.id);
		const seen: ServerEvent[] = [];
		const off = subscribe((event) => { seen.push(event); });
		try {
			const req = new Request("http://localhost:3000/api/companion/page", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					chatId: chat.id,
					pageId: "pg_evt00001",
					kind: "ink",
					hasContent: true,
					image: `data:image/png;base64,${PNG.toString("base64")}`,
					strokes: "[]",
				}),
			});
			const res = await companionSavePage(req);
			assert.equal(res.status, 200);
			assert.deepEqual(
				seen.filter((e) => e.type === "notebook-changed"),
				[{ type: "notebook-changed", chatId: chat.id }],
			);
		} finally {
			off();
		}
	});
});

describe("notebook chapters", () => {
	it("bounds a book page at full size and after zooming", () => {
		assert.deepEqual(paperView({ x: -50, y: 170, k: 0.1 }, 800, 1100), { x: 0, y: 0, k: 0.5 });
		assert.deepEqual(paperView({ x: 2000, y: 2000, k: 1 }, 800, 1100), { x: 800, y: 1100, k: 1 });
	});

	it("lets a book page move up only by what the keyboard covers", () => {
		assert.deepEqual(paperView({ x: 0, y: 900, k: 0.5 }, 800, 1100, 300), { x: 0, y: 600, k: 0.5 });
		assert.deepEqual(paperView({ x: 2000, y: 9000, k: 1 }, 800, 1100, 300), { x: 800, y: 1400, k: 1 });
		assert.deepEqual(paperView({ x: 0, y: 600, k: 0.5 }, 800, 1100), { x: 0, y: 0, k: 0.5 }, "back in place without the keyboard");
	});

	it("keeps facing pages in place across chapters, reloads, edits and deletion", async () => {
		const chat = chatStore.createChat("Test: book");
		createdChats.push(chat.id);
		const put = (pageId: string, chapter: unknown, extra: object = {}) => companionSavePage(new Request("http://localhost:3000/api/companion/page", {
			method: "PUT", body: JSON.stringify({ chatId: chat.id, pageId, baseVersion: 0, chapter, kind: "ink",
				hasContent: false, parts: [], pictures: [], full: true, ...extra }),
		}));
		const first = "pg_first001";
		const chapter = { title: "Equations", color: "Blue" };
		for (const bad of [{ ...chapter, title: " " }, { ...chapter, color: "constructor" }, "pg_unknown1"]) {
			assert.equal((await put(first, bad)).status, 400);
		}
		assert.equal((await put("pg_legacy01", undefined)).status, 200);
		assert.equal((await put(first, chapter)).status, 200);
		assert.equal((await put("pg_second02", { title: "Functions", color: "Green" })).status, 200);
		assert.equal((await put("pg_third003", first)).status, 200);
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)), []);
		assert.equal((await put("pg_third003", undefined, { baseVersion: 1, hasContent: true,
			parts: [{ col: 0, row: 0, strokes: "x" }],
			pictures: [{ x: 0, y: 0, width: 100, height: 100, image: PNG.toString("base64") }],
		})).status, 200);
		assert.equal((await put("pg_third003", chapter)).status, 409);
		assert.deepEqual(companionStateFor(chat.id).pages.map(p => p.chapter?.number), [undefined, 1, 1, 2]);
		notebookStore.deletePage(chat.id, first);
		assert.equal((await put("pg_fourth04", first, { kind: "photo", parts: undefined, hasContent: true, image: PNG.toString("base64") })).status, 200);
		const pages = companionStateFor(chat.id).pages;
		assert.deepEqual(pages[2]?.chapter, { ...chapter, id: first, number: 2 });
		assert.equal(pages[3]?.chapter?.number, 3);
		assert.deepEqual(changedPageAttachments(notebookStore.read(chat.id)).map(a => a.pageId), ["pg_third003", "pg_fourth04"]);
	});

	it("names a chapter at any page: it renames, splits and joins, in book order", async () => {
		const chat = chatStore.createChat("Test: chapter names");
		createdChats.push(chat.id);
		const add = (pageId: string, chapter: unknown) => companionSavePage(new Request("http://localhost:3000/api/companion/page", {
			method: "PUT", body: JSON.stringify({ chatId: chat.id, pageId, baseVersion: 0, chapter, kind: "ink", hasContent: false, parts: [], pictures: [], full: true }),
		}));
		const name = async (pageId: string, title: string, color = "Green") => {
			const res = await companionNameChapter(new Request("http://localhost:3000/api/companion/chapter", {
				method: "PUT", body: JSON.stringify({ chatId: chat.id, pageId, chapter: { title, color } }),
			}));
			const body = await res.json() as { pages?: Array<{ id: string; chapter: { title: string; number: number; color: string } }>; error?: string };
			return body.pages?.map((p) => `${p.id.slice(3, 5)} ${p.chapter.title || "–"} ${p.chapter.number}`) ?? [res.status, body.error];
		};
		const ids = ["pg_a1xxxxxx", "pg_a2xxxxxx", "pg_a3xxxxxx", "pg_b1xxxxxx", "pg_a4xxxxxx"] as const;
		const [a1, a2, a3, b1, a4] = ids;
		assert.equal((await add(a1, { title: "", color: "Blue" })).status, 200, "a new notebook starts without a name");
		await add(a2, a1);
		await add(a3, a1);
		await add(b1, { title: "Energie", color: "Amber" });
		await add(a4, a1);

		const events: ServerEvent[] = [];
		const stop = subscribe((e) => events.push(e));
		assert.deepEqual(await name(a1, "  Kräfte   und Bewegung ", "Blue"), ["a1 Kräfte und Bewegung 1", "a2 Kräfte und Bewegung 2", "a3 Kräfte und Bewegung 3", "a4 Kräfte und Bewegung 4", "b1 Energie 1"]);
		stop();
		assert.ok(events.some((e) => e.type === "notebook-changed"), "the desktop hears of it");
		await name(a1, "Kräfte", "Blue");

		assert.deepEqual(await name(a3, "Reibung"), ["a1 Kräfte 1", "a2 Kräfte 2", "a3 Reibung 1", "a4 Reibung 2", "b1 Energie 1"]);
		assert.deepEqual(companionStateFor(chat.id).pages.map((p) => p.chapter!.color), ["Blue", "Blue", "Green", "Green", "Amber"]);
		await add("pg_a5xxxxxx", a3);
		assert.equal(companionStateFor(chat.id).pages.at(-1)!.chapter!.number, 3, "+ goes on in the new chapter");
		notebookStore.deletePage(chat.id, "pg_a5xxxxxx");
		assert.deepEqual(await name(a4, ""), ["a1 Kräfte 1", "a2 Kräfte 2", "a3 Reibung 1", "a4 Reibung 2", "b1 Energie 1"], "no name on a later page: nothing happens");
		assert.deepEqual(await name(a3, ""), ["a1 Kräfte 1", "a2 Kräfte 2", "a3 Kräfte 3", "a4 Kräfte 4", "b1 Energie 1"], "without its name the chapter joins the one before");
		assert.deepEqual(await name(a1, "", "Blue"), ["a1 – 1", "a2 – 2", "a3 – 3", "a4 – 4", "b1 Energie 1"], "the first one has none before it");

		notebookStore.deletePage(chat.id, a3);
		assert.deepEqual(await name(a2, "Reibung"), ["a1 – 1", "a2 Reibung 1", "a4 Reibung 3", "b1 Energie 1"], "the gap of a deleted page moves along");
		assert.deepEqual(await name(a2, ""), ["a1 – 1", "a2 – 2", "a4 – 4", "b1 Energie 1"]);

		const before = notebookStore.read(chat.id);
		assert.equal((await name("pg_unknown1", "X"))[0], 400);
		assert.equal((await name(a1, "x".repeat(81)))[0], 400);
		assert.equal((await name(a1, "X", "Pink"))[0], 400);
		assert.deepEqual(notebookStore.read(chat.id), before);
	});
});

describe("the name line of a page", () => {
	// Every letter as wide as half the font size.
	const measure: Measure = (text, size) => text.length * size / 2;
	const pen = (x0: number, y0: number, x1: number, y1: number): Stroke => ({ tool: "pen", color: "#000", width: 5, points: [[x0, y0, 0.5], [x1, y1, 0.5]] });
	const word = (x0: number, x1: number) => [pen(x0, 60, x1, 120)];

	it("takes the pen's writing in the strip, and no slip of the pen", () => {
		assert.ok(onNameLine(pen(100, 40, 300, 150)));
		assert.ok(!onNameLine(pen(100, 40, 300, 400)), "a tall stroke of the page below");
		assert.ok(!onNameLine({ ...pen(100, 40, 300, 150), tool: "highlighter" }));
		const name = word(100, 300);
		assert.deepEqual(nameInk([...name, pen(100, 500, 300, 560)]), name);
		assert.deepEqual(nameInk([pen(100, 60, 120, 80)]), []);
	});

	it("leaves pages alone that already have writing at the top", () => {
		assert.ok(!writtenAtTop([pen(100, 500, 300, 560)], "Kräfte", measure));
		assert.ok(writtenAtTop(word(900, 1200), "Kräfte", measure));
		assert.ok(!writtenAtTop([pen(80, 135, 300, 140)], "Kräfte", measure), "a line under the printed name");
		assert.ok(writtenAtTop([pen(80, 90, 300, 95)], "Kräfte", measure), "a line across it");
		assert.ok(writtenAtTop([pen(150, 100, 200, 500)], "Kräfte", measure), "a stroke from below that reaches it");
	});

	it("replaces the words under the writing and adds what stands beside them", () => {
		// Each letter is 32 wide: "Kräfte" 80–272, "und" 304–400, "Energie" 432–656.
		const name = "Kräfte und Energie";
		assert.deepEqual(nameBox(name, measure), { x0: 80, y0: 50, x1: 656, y1: 118 });
		assert.deepEqual(splitName(name, word(300, 410), measure), { before: "Kräfte", under: "und", after: "Energie" });
		assert.deepEqual(splitName(name, word(700, 900), measure), { before: name, under: "", after: "" });
		assert.deepEqual(splitName(name, word(90, 640), measure), { before: "", under: name, after: "" });
		assert.deepEqual(splitName(name, word(410, 425), measure), { before: "Kräfte und", under: "", after: "Energie" });
		assert.deepEqual(splitName(name, [], measure), { before: name, under: "", after: "" });
		assert.deepEqual(splitName("", word(90, 640), measure), { before: "", under: "", after: "" });
	});
});
