import { isCourseHistory } from "../core/contracts/research-course.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { PlanTree } from "../core/contracts/plan.ts";
import type { Course, Paper } from "../core/contracts/research-course.ts";
import { isCourseNotice } from "../core/input-events.ts";
import { newMessageId, type LhMessage } from "../core/native-messages.ts";
import { planBlocksFor } from "../core/plan-blocks.ts";
import { planResult } from "../agent/tools/plan.ts";
import { CourseError, readCourse, saveCourse, type CourseRecord } from "../store/research-courses.ts";
import { courseHistory } from "./course-context.ts";
import { courseTree } from "./course-roadmap.ts";
import { stores } from "./stores.ts";

export function activeChat(course: Course) {
	const chat = course.chatId && stores.chatStore.getChat(course.chatId);
	if (!chat || !chat.tree || chat.course?.courseId !== course.id || isCourseHistory(chat.course)) {
		throw new CourseError("Reopen the active course to restore its plan.", 409);
	}
	return { ...chat, tree: chat.tree };
}

function quote(text: string) {
	return text.replace(/[<>{}\[\]*_\x60\\]/g, "").replace(/\s+/g, " ").slice(0, 160);
}

export function citation(c: Course, paper: Paper) {
	return "[" + quote(paper.title) + "](/api/research/" + c.id + "/papers/" + paper.id + "?v=" + c.current!.version + "&page=" + paper.page + ")";
}

export function convertCourse(c: CourseRecord) {
	const { lessons, brief } = c.current!;
	const history = courseHistory(c);
	const prior = history.find(e => e.unanswered) ?? history.find(e => !e.completed) ?? history[0];
	const start = lessons.find(t => t.id === prior?.id && !prior.completed) ?? lessons.find(t => !c.progress[t.id]?.done) ?? lessons[0];
	const source = brief.papers.find(p => start?.paperIds.includes(p.id));
	if (!start || !source) throw new CourseError("The saved course has no supported starting topic.", 409);
	const german = /[äöüß]|\b(ich|wie|welche|der|das|und|ist|bei|sind|warum|kann|durch|mit|für|über|von|ein)\b/i.test(c.goal + " " + start.goal);
	const recap = [];
	if (prior) {
		recap.push((german ? "Zuletzt bearbeitet" : "Earlier work") + " „" + quote(prior.title) + "“.");
		const completed = history.filter(e => e.completed).slice(0, 3);
		if (completed.length) recap.push((german ? "Als abgeschlossen markiert" : "Marked complete") + " · " + completed.map(e => quote(e.title)).join(", ") + ".");
		const answer = history.find(e => e.answers.length)?.answers.at(-1);
		if (answer) recap.push((german ? "Deine Antwort" : "Your answer") + " „" + quote(answer) + "“.");
		const note = history.find(e => e.learnerNote);
		if (note) recap.push((german ? "Deine Notiz zu " : "Your note on ") + quote(note.title) + " · " + quote(note.learnerNote));
		if (prior.unanswered) recap.push(german ? "Wir können auf die offene Frage zurückkommen." : "We can revisit your unanswered question.");
	}
	const intro = german ? "Beginnen wir mit „" + quote(start.title) + "“." : "Let's start with “" + quote(start.title) + "”.";
	const question = german ? "Wie würdest du mit dieser Studie die Frage des Kurses untersuchen?" : "How would you use this study to investigate the course question?";
	const tree = courseTree(lessons.map(t => {
		if (!/^[a-z0-9]+([_-][a-z0-9]+)*$/.test(t.id)) throw new CourseError("Invalid saved topic.", 409);
		const label = quote(t.title).trim();
		const title = label.length > 55 ? label.slice(0, 54).replace(/\s+\S*$/, "") + "…" : label;
		return { ...t, title: title || t.id };
	}));
	c.pendingPublication = { tree, text: [recap.join(" "), intro + " " + citation(c, source), question].filter(Boolean).join("\n\n") };
}

function openingMessages(tree: PlanTree, text: string, callId: string): LhMessage[] {
	const mermaid = ["graph TD", ...tree.nodes.map(n => n.id + "[" + n.title + "]"), ...tree.edges.map(e => e.from + " --> " + e.to)].join("\n");
	const timestamp = Date.now();
	const assistant = {
		role: "assistant", api: "faux", provider: "synthetic", model: "course-plan", timestamp,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	} as const;
	const result = planResult(tree);
	const plan: LhMessage[] = [
		{ ...assistant, id: newMessageId(), stopReason: "toolUse", content: [{ type: "toolCall", id: callId, name: "plan_init", arguments: { mermaid } }] },
		{ id: newMessageId(), role: "toolResult", toolName: "plan_init", toolCallId: callId, timestamp, isError: false,
			content: [{ type: "text", text: result.text }], details: result.details as unknown as ToolResultMessage["details"] },
	];
	return [...plan, ...planBlocksFor([], plan, tree, plan),
		{ ...assistant, id: newMessageId(), stopReason: "stop", content: [{ type: "text", text }] }];
}

function beforeRetryableTurn(messages: LhMessage[]) {
	let index = messages.findLastIndex(m => m.role !== "custom" || m.customType !== "plan-block") + 1;
	const tail = index;
	while (index > 0) {
		const last = messages[index - 1]!;
		if (last.role !== "assistant" || (last.stopReason !== "error" &&
			!(last.content[0]?.type === "text" && isCourseNotice(last.content[0].text)))) break;
		index--;
	}
	return index === tail ? messages.length : index;
}

function applyPublication(c: CourseRecord) {
	const { tree, text } = c.pendingPublication!;
	const id = c.chatId!;
	const callId = "course_plan_" + c.current!.version;
	const now = new Date().toISOString();
	const existing = stores.chatStore.getChat(id);
	if (existing) {
		const chat = activeChat(c);
		if (chat.messages.some(m => m.id === callId || (m.role === "toolResult" && m.toolCallId === callId))) return;
		const marker: LhMessage = { id: callId, role: "custom", customType: "plan-block", display: true,
			content: "", details: { planCallId: callId, courseUpdate: tree, text }, timestamp: Date.now() };
		chat.messages.splice(beforeRetryableTurn(chat.messages), 0, marker);
		stores.publishCourseChat({ ...chat, tree, updatedAt: now });
		return;
	}
	const org = stores.sourceOrganizationStore.read();
	if (!org.folders.some(f => f.id === c.folderId)) {
		org.folders.push({ id: c.folderId!, parentId: null, name: c.goal.slice(0, 100), createdAt: now });
	}
	org.placements[id] = { folderId: c.folderId! };
	stores.sourceOrganizationStore.write(org);
	const strong = stores.settingsStore.readSettings()?.models?.strong;
	const chat: ChatRecord = {
		id, title: c.goal.slice(0, 100), course: { courseId: c.id }, createdAt: now, updatedAt: now, tree,
		messages: openingMessages(tree, text, callId),
		settings: strong?.model && { model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel },
	};
	stores.publishCourseChat(chat);
}

export function saveCourseWithPlan(c: CourseRecord) {
	if (!c.pendingPublication) return saveCourse(c);
	const before = readCourse(c.id);
	c.chatId ??= "chat_" + c.id;
	c.folderId ??= "folder_" + c.id;
	saveCourse(c);
	try {
		applyPublication(c);
	} catch (error) {
		saveCourse({ ...before, revision: c.revision });
		throw error;
	}
	delete c.pendingPublication;
	saveCourse(c);
}
