import { randomUUID } from "node:crypto";
import type { Usage } from "@earendil-works/pi-ai";
import type { Brief, Course, CourseResponse, Edition, Paper } from "../core/contracts/research-course.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { ROLE_SLOT } from "../core/settings.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { courseDirectory, CourseError, listCourseIds, publicCourse, readCourse, saveCourse, type CourseRecord } from "../store/research-courses.ts";
import { stores } from "./stores.ts";
import { providerKeyPresent } from "./keys.ts";
import { checkedPages, coursePaper } from "./course-context.ts";
import { planCourse } from "./course-roadmap.ts";
import { runCourseResearch } from "./course-research.ts";

function researchEngine() {
	const spec = resolveRoleSpec("researcher", stores.settingsStore.readSettings());
	if (!spec || !providerKeyPresent(spec.provider)) {
		throw new CourseError("Configure a research model and its provider in desktop Settings, then retry.", 409);
	}
	if (!connectionBackgroundAllowed(spec.provider)) {
		throw new CourseError("Enable background research for this connection in desktop Settings or choose another model.", 409);
	}
	return piEngineForSpec(spec, true, undefined, () => stores.settingsStore.readSettings()?.models?.[ROLE_SLOT.researcher]?.cacheRetention);
}

function mergeBrief(base: Brief | undefined, additions: Brief): Brief {
	if (!base) return additions;
	const seen = new Set(base.papers.flatMap(p => [p.id, p.doi.toLowerCase(), p.checksum]).filter(Boolean));
	const papers = additions.papers.filter(p => !seen.has(p.id) && !seen.has(p.doi.toLowerCase()) && !seen.has(p.checksum));
	return {
		summary: [base.summary, additions.summary].filter(Boolean).join("\n\n"),
		papers: [...base.papers, ...papers],
		conflicts: [...new Set([...base.conflicts, ...additions.conflicts])],
		searches: [...new Set([...base.searches, ...additions.searches])],
		gaps: [...base.gaps, ...additions.gaps].filter(g => !g.url || !papers.some(p => p.url === g.url)),
	};
}

function verifyPapers(courseId: string, papers: Paper[]) {
	const directory = courseDirectory(courseId);
	const ids = new Set<string>();
	for (const paper of papers) {
		if (!/^[\w-]+$/.test(paper.id) || ids.has(paper.id) || !paper.reviewEvidence.trim()) {
			throw new CourseError("Unverified or duplicate paper. Recheck the collection.", 409);
		}
		ids.add(paper.id);
		checkedPages(directory, paper);
	}
}

function publish(c: CourseRecord, lessons: Edition["lessons"]) {
	if (!c.draft?.papers.length) throw new CourseError("No readable papers to approve.");
	const brief = mergeBrief(c.current?.brief, c.draft);
	verifyPapers(c.id, brief.papers);
	const refs = new Set(brief.papers.map(p => p.id));
	if (!lessons.length || lessons.some(l => !l.paperIds.length || l.paperIds.some(id => !refs.has(id)))) {
		throw new CourseError("The roadmap has missing evidence.", 409);
	}
	if (c.current) c.history.push(c.current);
	c.current = { version: (c.current?.version ?? 0) + 1, brief, lessons };
	finishReview(c);
}

function finishReview(c: CourseRecord) {
	c.status = "ready";
	c.activity = "";
	c.excluded = [];
	delete c.error;
	delete c.draft;
	delete c.proposed;
	delete c.question;
	delete c.changes;
	delete c.task;
}

function field(value: unknown, optional = false) {
	if (typeof value !== "string" || (!optional && !value.trim()) || value.length > 2000) {
		throw new CourseError("Enter text up to 2,000 characters.");
	}
	return value.trim();
}

function openLesson(c: CourseRecord, lessonId: unknown) {
	const lesson = c.current?.lessons.find(item => item.id === lessonId);
	if (!lesson) throw new CourseError("Choose an approved lesson.", 409);
	const previous = c.progress[lesson.id];
	let chat = previous && stores.chatStore.getChat(previous.chatId);
	if (chat && (chat.course?.courseId !== c.id || chat.course.lessonId !== lesson.id)) {
		throw new CourseError("This lesson belongs to a different course.", 409);
	}
	if (!chat) {
		const org = stores.sourceOrganizationStore.read();
		const folder = org.folders.find(f => f.id === c.folderId);
		if (!folder) {
			c.folderId = "folder_" + randomUUID();
			org.folders.push({ id: c.folderId, parentId: null, name: c.goal.slice(0, 100), createdAt: new Date().toISOString() });
		}
		chat = stores.chatStore.createChat(lesson.title, undefined, { courseId: c.id, lessonId: lesson.id });
		const strong = stores.settingsStore.readSettings()?.models?.strong;
		if (strong?.model) stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
		});
		org.placements[chat.id] = { folderId: c.folderId! };
		stores.sourceOrganizationStore.write(org);
		c.progress[lesson.id] = { chatId: chat.id, done: false, note: "" };
	}
	c.lastLesson = lesson.id;
	return { chatId: chat.id, opening: chat.messages.length ? undefined : lesson.goal };
}

interface CourseRun { controller: AbortController; firstRevision: number }
const globalRuns = globalThis as typeof globalThis & { __lhCourseRuns?: Map<string, CourseRun> };
const runs = globalRuns.__lhCourseRuns ??= new Map<string, CourseRun>();
const busy = (c: Course) => c.status === "searching" || c.status === "planning";

function load(id: string) {
	const c = readCourse(id);
	if (busy(c) && !runs.has(id)) {
		c.status = "stopped";
		c.activity = "Research was interrupted. Retry to use saved work.";
		saveCourse(c);
	}
	return c;
}

export function createCourseService(deps = {
	research: runCourseResearch, plan: planCourse, engine: researchEngine,
}) {
	function start(c: CourseRecord, task: "research" | "plan") {
		if (runs.has(c.id)) throw new CourseError("This course is already working.", 409);
		const controller = new AbortController();
		c.task = task;
		c.status = task === "research" ? "searching" : "planning";
		c.activity = task === "research" ? "Preparing research…" : "Preparing the roadmap…";
		delete c.error;
		saveCourse(c);
		runs.set(c.id, { controller, firstRevision: c.revision });
		void work(c, controller).catch(error => {
			console.error("Could not save research progress", error);
		}).finally(() => {
			if (runs.get(c.id)?.controller === controller) runs.delete(c.id);
		});
	}

	async function work(initial: CourseRecord, controller: AbortController) {
		const { id, goal, question, limit, current, task } = initial;
		const { signal } = controller;
		const update = (change: (c: CourseRecord) => void) => {
			if (signal.aborted || runs.get(id)?.controller !== controller) return;
			const c = readCourse(id);
			change(c);
			saveCourse(c);
		};
		const usage = (u: Usage) => update(c => {
			c.usage.tokens += u.totalTokens;
			c.usage.cost += u.cost.total;
		});
		try {
			const engine = deps.engine();
			if (task === "research") {
				const base = initial.draft;
				const existing = [...(current?.brief.papers ?? []), ...(base?.papers ?? [])];
				const checkpoint = (brief: Brief) => update(c => {
					const incoming = brief.papers.filter(p => !c.excluded.includes(p.doi) && !existing.some(old =>
						p.checksum === old.checksum || p.id === old.id || (p.doi && p.doi.toLowerCase() === old.doi.toLowerCase())));
					c.draft = mergeBrief(base, { ...brief, papers: incoming });
				});
				const brief = await deps.research({ goal, question, limit, existing, excludedDois: initial.excluded, signal, engine, usage, checkpoint,
					directory: courseDirectory(id), activity: value => update(c => { c.activity = value; }) });
				signal.throwIfAborted();
				checkpoint(brief);
				const draft = readCourse(id).draft!;
				verifyPapers(id, draft.papers);
				if (!current || !draft.papers.length) {
					update(c => {
						c.status = "review";
						c.activity = draft.papers.length ? "Research ready for review" : "No new eligible papers found";
						delete c.task;
					});
					return;
				}
				update(c => { c.task = "plan"; c.status = "planning"; c.activity = "Comparing new evidence…"; });
			}
			const brief = readCourse(id).draft!;
			const plan = await deps.plan({ goal, question, current, brief, engine, signal, usage });
			signal.throwIfAborted();
			update(c => {
				if (!current) publish(c, plan.lessons);
				else {
					c.status = "review";
					c.activity = "Review proposed changes";
					c.changes = plan.changes;
					c.proposed = plan.lessons;
					delete c.task;
				}
			});
		} catch (error) {
			update(c => {
				c.status = "failed";
				c.activity = "Work paused";
				c.error = error instanceof Error ? error.message.slice(0, 350) : "Research failed. Retry to resume.";
			});
		}
	}

	function create(goal: unknown, limit: unknown): CourseResponse {
		if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 20) {
			throw new CourseError("Choose a limit between 1 and 20 papers.");
		}
		const c: CourseRecord = { id: "course_" + randomUUID(), goal: field(goal), limit, status: "searching",
			revision: 0, updated: "", progress: {}, usage: { tokens: 0, cost: 0 }, history: [], excluded: [], activity: "" };
		start(c, "research");
		return { course: publicCourse(readCourse(c.id)) };
	}

	function act(id: string, body: Record<string, unknown>): CourseResponse {
		const c = load(id);
		const { action, lessonId } = body;
		const run = runs.get(id);
		const stoppingCurrentRun = action === "stop" && busy(c) && run && typeof body.revision === "number"
			&& Number.isSafeInteger(body.revision) && body.revision >= run.firstRevision && body.revision <= c.revision;
		if (body.revision !== c.revision && !stoppingCurrentRun) {
			throw new CourseError("This course changed. Refresh and review the latest version.", 409);
		}
		let opened;
		if (action === "open") opened = openLesson(c, lessonId);
		else if (action === "progress") {
			const lesson = c.current?.lessons.find(l => l.id === lessonId);
			const entry = lesson && c.progress[lesson.id];
			if (!entry || typeof body.done !== "boolean") throw new CourseError("Open the lesson before saving progress.");
			entry.note = field(body.note, true);
			entry.done = body.done;
		} else if (action === "stop" && busy(c)) {
			run?.controller.abort();
			runs.delete(id);
			c.status = "stopped";
			c.activity = "Stopped. Retry to use saved work.";
		} else if (action === "retry" && (c.status === "failed" || c.status === "stopped") && c.task) {
			start(c, c.task);
			return { course: publicCourse(readCourse(id)) };
		} else if (action === "expand" && c.current && c.status === "ready") {
			c.question = field(body.question);
			start(c, "research");
			return { course: publicCourse(readCourse(id)) };
		} else if (action === "adjust" && !c.current && c.status === "review" && c.draft) {
			const exclude = body.exclude;
			const draft = c.draft;
			if (!Array.isArray(exclude) || !exclude.every(key => draft.papers.some(p => p.id === key))) {
				throw new CourseError("Check your selection.");
			}
			if (exclude.length) {
				c.excluded.push(...draft.papers.filter(p => exclude.includes(p.id)).map(p => p.doi));
				draft.papers = draft.papers.filter(p => !exclude.includes(p.id));
				draft.summary = draft.papers.map(p => p.finding).join("\n");
				draft.conflicts = [];
			}
			const question = field(body.question, true);
			if (question) {
				c.question = question;
				start(c, "research");
				return { course: publicCourse(readCourse(id)) };
			}
		} else if (action === "approve" && c.status === "review" && c.draft?.papers.length) {
			verifyPapers(id, c.draft.papers);
			if (c.current && c.proposed) publish(c, c.proposed);
			else if (!c.current) {
				start(c, "plan");
				return { course: publicCourse(readCourse(id)) };
			} else throw new CourseError("The comparison is incomplete.", 409);
		} else if (action === "decline" && c.current && !busy(c)) finishReview(c);
		else throw new CourseError("This action isn't available. Refresh the course.", 409);
		saveCourse(c);
		return { course: publicCourse(c), ...opened };
	}
	return { create, act };
}

const service = createCourseService();

export function courseRequest(operation: () => Response) {
	try { return operation(); }
	catch (err) {
		if (err instanceof CourseError) return Response.json({ error: err.message }, { status: err.status });
		console.error("Course request failed", err);
		return Response.json({ error: "Could not read or save this course. Check the desktop app." }, { status: 500 });
	}
}

export function researchGet(params: URLSearchParams, id?: string) {
	return courseRequest(() => {
		if (id) return Response.json({ course: publicCourse(load(id)) });
		const chatId = params.get("chatId");
		if (chatId) {
			if (!/^[\w-]+$/.test(chatId)) throw new CourseError("Invalid chat.");
			const binding = stores.chatStore.getChat(chatId)?.course;
			return Response.json(binding ? { course: publicCourse(load(binding.courseId)), lessonId: binding.lessonId } : { course: null });
		}
		return Response.json({ courses: listCourseIds().map(key => publicCourse(load(key))).sort((a,b) => b.updated.localeCompare(a.updated)) });
	});
}

export function researchPost(body: unknown, id?: string) {
	return courseRequest(() => {
		if (!body || typeof body !== "object" || Array.isArray(body)) throw new CourseError("Invalid course request.");
		const input = body as Record<string, unknown>;
		return Response.json(id ? service.act(id, input) : service.create(input.goal, input.limit));
	});
}

export function researchPaper(id: string, paperId: string, params: URLSearchParams) {
	return courseRequest(() => coursePaper(id, paperId, params));
}
