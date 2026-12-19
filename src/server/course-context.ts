import type { Course, CourseBinding, Edition, LessonContext, Paper } from "../core/contracts/research-course.ts";
import { userFacingTextOf } from "../core/native-messages.ts";
import { courseDirectory, CourseError, readCourse } from "../store/research-courses.ts";
import { readOriginal, readPassages } from "../store/course-papers.ts";
import { stores } from "./stores.ts";

function lessonHistory(edition: Edition, binding: CourseBinding, progress: Course["progress"]) {
	const history = [];
	let remaining = 6000;
	for (const lesson of [...edition.lessons].reverse()) {
		const entry = progress[lesson.id];
		if (!entry || lesson.id === binding.lessonId) continue;
		const chat = stores.chatStore.getChat(entry.chatId);
		if (chat?.course?.courseId !== binding.courseId || chat.course.lessonId !== lesson.id) continue;
		const answers = chat.messages.filter(m => m.role === "user" ||
			(m.role === "toolResult" && ["probe", "recall", "quiz", "explain", "ask_user_question"].includes(m.toolName)))
			.slice(-3).map(m => userFacingTextOf(m.content).join(" ").slice(0, 450));
		const entryText = JSON.stringify({ title: lesson.title, completed: entry.done, learnerNote: entry.note, answers });
		if (entryText.length > remaining) break;
		history.unshift(entryText);
		remaining -= entryText.length;
	}
	return "[" + history.join(",") + "]";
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

export function lessonContext(binding: CourseBinding, chatId: string): LessonContext {
	const { courseId, lessonId } = binding;
	const record = readCourse(courseId);
	if (record.progress[lessonId]?.chatId !== chatId) throw new CourseError("This lesson session has changed.", 409);
	const edition = record.current;
	const lesson = edition?.lessons.find(item => item.id === lessonId);
	if (!edition || !lesson) throw new CourseError("This lesson has no approved evidence.", 409);
	const directory = courseDirectory(courseId);
	const primary = new Set(lesson.paperIds);
	const papers = [...edition.brief.papers].sort((a, b) => Number(primary.has(b.id)) - Number(primary.has(a.id)));
	if (!primary.size || lesson.paperIds.some(id => !papers.some(p => p.id === id))) {
		throw new CourseError("A lesson reference is missing.", 409);
	}
	const passages = Object.fromEntries(papers.map(p => [p.id, checkedPages(directory, p)]));
	return { courseId, lesson, version: edition.version, papers, passages, handoff: lessonHistory(edition, binding, record.progress) };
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
