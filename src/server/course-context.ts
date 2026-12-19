import { isCourseHistory } from "../core/contracts/research-course.ts";
import type { Course, CourseBinding, CourseContext, Paper } from "../core/contracts/research-course.ts";
import { derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { pendingQuestionOf, userFacingTextOf } from "../core/native-messages.ts";
import type { QuestionAnswerData } from "../core/question-core.ts";
import { courseDirectory, CourseError, readCourse } from "../store/research-courses.ts";
import { readOriginal, readPassages } from "../store/course-papers.ts";
import { stores } from "./stores.ts";
import { courseTopics } from "./course-roadmap.ts";

export function courseHistory(course: Course) {
	const entries = [];
	for (const lesson of course.current?.lessons ?? []) {
		const entry = course.progress[lesson.id];
		if (!entry) continue;
		const chat = stores.chatStore.getChat(entry.chatId);
		if (chat?.course?.courseId !== course.id || chat.course.lessonId !== lesson.id || !chat.messages.length) continue;
		const answers = chat.messages.flatMap(m => {
			if (m.role === "user") {
				const text = userFacingTextOf(m.content).join(" ");
				return [lesson.title, lesson.goal, "Start this research lesson: " + lesson.title].includes(text) ? [] : [text];
			}
			if (m.role !== "toolResult" || m.isError) return [];
			const answer = m.details as Partial<QuestionAnswerData> | undefined;
			if (!answer?.questionText || answer.dismissed) return [];
			return [[...(answer.answers ?? []).map(a => a.label), answer.text, answer.other, answer.thinking].filter(Boolean).join(" ")];
		}).filter(Boolean).slice(-2).map(text => text.slice(0, 300));
		const pending = pendingQuestionOf(chat.messages);
		const question = (pending?.input as { question?: string } | undefined)?.question;
		entries.push({ id: lesson.id, title: lesson.title, completed: entry.done, learnerNote: entry.note.slice(0, 300),
			answers, unanswered: question?.slice(0, 500), updated: chat.updatedAt });
	}
	return entries.sort((a, b) => b.updated.localeCompare(a.updated));
}

export function checkedPages(directory: string, paper: Paper) {
	try {
		const pages = readPassages(directory, paper);
		const passage = pages.find(p => p.page === paper.page);
		const normalize = (s: string) => s.replace(/\s+/gu, " ").trim();
		if (!passage || !normalize(paper.quote) || !normalize(passage.text).includes(normalize(paper.quote))) {
			throw new Error("Missing supporting passage.");
		}
		return pages;
	} catch {
		throw new CourseError("The saved paper or supporting passage is missing or changed. Check “" + paper.title + "”.", 409);
	}
}

export function courseContext(binding: CourseBinding, chatId: string): CourseContext {
	const { courseId } = binding;
	const record = readCourse(courseId);
	const chat = stores.chatStore.getChat(chatId);
	if (isCourseHistory(binding) || record.chatId !== chatId || chat?.course?.courseId !== courseId || isCourseHistory(chat.course) ||
		!chat.tree || record.pendingPublication || !record.current) throw new CourseError("Reopen the active course.", 409);
	const { version, brief: { papers } } = record.current;
	const topics = courseTopics(chat.tree);
	if (!topics.length || topics.some(t => !t.paperIds.length || t.paperIds.some(id => !papers.some(p => p.id === id)))) {
		throw new CourseError("A topic reference is missing.", 409);
	}
	const directory = courseDirectory(courseId);
	const passages = Object.fromEntries(papers.map(p => [p.id, checkedPages(directory, p)]));
	const activeId = derivePlanStatusesLh(chat.tree, chat.messages).current ?? undefined;
	const history = courseHistory(record);
	const priorWork = history.slice(0, 6);
	const pending = history.find(entry => entry.unanswered);
	if (pending && !priorWork.includes(pending)) priorWork[priorWork.length - 1] = pending;
	const handoff = JSON.stringify({ courseNote: record.note, priorWork });
	return { courseId, version, comparison: record.current.comparison, goal: record.goal, topics, activeId, papers, passages, handoff };
}

export function coursePaper(courseId: string, paperId: string, params: URLSearchParams) {
	const course = readCourse(courseId);
	const version = Number(params.get("v"));
	const edition = [course.current, ...course.history].find(e => e?.version === version);
	const brief = params.has("draft")
		? (Number(params.get("draft")) === course.revision ? course.draft : undefined)
		: edition?.brief;
	const paper = brief?.papers.find(item => item.id === paperId);
	if (!paper) throw new CourseError("This paper is unavailable in the requested version.", 404);
	const directory = courseDirectory(courseId);
	const pages = checkedPages(directory, paper);
	const page = Number(params.get("page") ?? paper.page);
	const lastPage = pages.at(-1)?.page ?? 0;
	if (!Number.isInteger(page) || page < 1 || page > lastPage) throw new CourseError("This page is unavailable.", 404);
	if (params.get("view") === "text") {
		const passage = pages.find(p => p.page === page) ?? { page, text: "No readable text on this page. See the saved PDF on desktop." };
		return Response.json({ ...passage, pages: lastPage, title: paper.title, format: paper.format },
			{ headers: { "Cache-Control": "private, no-store" } });
	}
	const pdf = paper.format === "pdf";
	return new Response(pdf ? new Uint8Array(readOriginal(directory, paper)) : pages.map(p => p.text).join("\n\n"), {
		headers: {
			"Content-Type": pdf ? "application/pdf" : "text/plain; charset=utf-8",
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Disposition": pdf ? 'inline; filename="paper.pdf"' : 'inline; filename="paper.txt"',
		},
	});
}
