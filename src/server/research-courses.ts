import { randomUUID } from "node:crypto";
import type { Usage } from "@earendil-works/pi-ai";
import type { Brief, Course, CourseResponse, Edition, Paper } from "../core/contracts/research-course.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { ROLE_SLOT } from "../core/settings.ts";
import { emit } from "../core/events.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { courseDirectory, CourseError, deleteCourseFiles, listCourseIds, publicCourse, readCourse, saveCourse, type CourseRecord } from "../store/research-courses.ts";
import { deleteIdleSessions } from "./chats.ts";
import { stores } from "./stores.ts";
import { providerKeyPresent } from "./keys.ts";
import { compactionInFlight } from "./compaction.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { activeChat, citation, convertCourse, saveCourseWithPlan } from "./course-session.ts";
import { checkedPages, coursePaper } from "./course-context.ts";
import { courseTopics, courseTree, planCourse } from "./course-roadmap.ts";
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

function mergeBrief(base: Brief | undefined, additions: Brief, excluded: string[] = []): Brief {
	if (!base) return additions;
	const seen = new Set(base.papers.flatMap(p => [p.id, p.doi.toLowerCase(), p.checksum]).filter(Boolean));
	const incoming = additions.papers.filter(p => !seen.has(p.id) && !seen.has(p.doi.toLowerCase()) && !seen.has(p.checksum));
	const papers = [...base.papers, ...incoming];
	const included = new Set([...papers.map(p => p.doi), ...excluded].map(doi => doi.toLowerCase()));

	// Replace each DOI's last outcome, retaining checks that didn't fit a smaller retry budget.
	const outcomes = new Map<string, Brief["gaps"][number]>();
	const retained = base.gaps.filter(g => g.url || (base.papers.length && !additions.summary && (
		g.stage === "coverage" || (g.stage === "comparison" && !additions.gaps.some(next => next.stage === "comparison"))
	)));
	const details = [];
	for (const gap of [...retained, ...additions.gaps]) {
		if (gap.url?.startsWith("https://doi.org/")) {
			const doi = gap.url.slice("https://doi.org/".length).toLowerCase();
			if (!included.has(doi)) outcomes.set(doi, gap);
		} else {
			details.push(gap);
		}
	}
	const checked = included.size + [...outcomes.values()].filter(g => g.stage !== "deferred" || g.attempts).length;
	const leads = new Map([...(base.leads ?? []), ...(additions.leads ?? [])]
		.filter(p => !included.has(p.doi.toLowerCase()) && !outcomes.has(p.doi.toLowerCase())).map(p => [p.doi.toLowerCase(), p]));
	return {
		checked, papers, gaps: [...outcomes.values(), ...details],
		leads: [...leads.values()].slice(0, 120),
		unavailable: additions.unavailable,
		summary: additions.summary || (base.papers.length ? base.summary : ""),
		conflicts: [...new Set([...base.conflicts, ...additions.conflicts])],
		searches: base.papers.length ? [...new Set([...base.searches, ...additions.searches])] : additions.searches,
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
		throw new CourseError("The plan has missing evidence.", 409);
	}
	// A published edition has no active queue. Retain the unchecked titles as unverified links.
	const waiting = brief.gaps.filter(g => g.stage === "deferred");
	if (waiting.length) {
		brief.leads = [...waiting.map(g => ({ title: g.title, pmcid: g.pmcid, availability: "ready" as const, doi: g.url!.slice("https://doi.org/".length) })), ...(brief.leads ?? [])].slice(0, 120);
		brief.gaps = brief.gaps.filter(g => g.stage !== "deferred");
	}
	if (c.current) c.history.push(c.current);
	c.current = { version: (c.current?.version ?? 0) + 1, brief, lessons: c.current?.lessons ?? [] };
	finishReview(c);
}

function finishReview(c: CourseRecord) {
	c.status = "ready";
	c.activity = "";
	c.excluded = [];
	delete c.leadBatch;
	delete c.error;
	delete c.draft;
	delete c.proposed;
	delete c.preview;
	delete c.planTopics;
	delete c.question;
	delete c.changes;
	delete c.reviewNote;
	delete c.task;
}

function field(value: unknown, optional = false) {
	if (typeof value !== "string" || (!optional && !value.trim()) || value.length > 2000) {
		throw new CourseError("Enter text up to 2,000 characters.");
	}
	return value.trim();
}

function ensureCourseSession(c: CourseRecord) {
	if (!c.current) throw new CourseError("Approve the papers before opening this course.", 409);
	if (c.chatId) return activeChat(c);
	verifyPapers(c.id, c.current.brief.papers);
	convertCourse(c);
	saveCourseWithPlan(c);
	return activeChat(c);
}

interface CourseRun { controller: AbortController; firstRevision: number }
const globalRuns = globalThis as typeof globalThis & { __lhCourseRuns?: Map<string, CourseRun> };
const runs = globalRuns.__lhCourseRuns ??= new Map<string, CourseRun>();
const busy = (c: Course) => c.status === "searching" || c.status === "planning";

export function deleteResearchCourse(id: string, revision: unknown, mode: unknown = "preserve-graph") {
	if (typeof revision !== "number" || !Number.isSafeInteger(revision)) {
		throw new CourseError("Select a course and its current version.");
	}
	if (mode !== "preserve-graph" && mode !== "delete-nodes") throw new CourseError("Invalid course deletion mode.");
	const course = readCourse(id);
	if (course.revision !== revision) throw new CourseError("This course changed. Refresh and review the latest version.", 409);
	if (busy(course) || runs.has(id) || course.pendingPublication) {
		throw new CourseError("This course is still working. Wait for it to finish or stop research first.", 409);
	}
	const result = deleteIdleSessions({ course, mode });
	if ("error" in result) throw new CourseError(result.error, result.status);
	emit("activity-changed", {});
	deleteCourseFiles(id);
	return result;
}

function load(id: string) {
	const c = readCourse(id);
	if (c.pendingPublication) saveCourseWithPlan(c);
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
	function start(c: CourseRecord, task: NonNullable<CourseRecord["task"]>) {
		if (runs.has(c.id)) throw new CourseError("This course is already working.", 409);
		const controller = new AbortController();
		delete c.reviewNote;
		c.task = task;
		c.status = task === "plan" ? "planning" : "searching";
		c.activity = task === "plan" ? "Preparing the course plan…" : task === "checks" ? "Retrying incomplete checks…" : "Preparing research…";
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
			saveCourseWithPlan(c);
		};
		const usage = (u: Usage) => update(c => {
			c.usage.tokens += u.totalTokens;
			c.usage.cost += u.cost.total;
		});
		try {
			const engine = deps.engine();
			if (task === "research" || task === "checks" || task === "leads") {
				const targeted = task !== "research";
				const batch = task === "leads" ? initial.leadBatch : undefined;
				const base = initial.draft;
				const leadChecks = batch && (base?.leads ?? []).filter(p => batch.dois.includes(p.doi) && p.availability !== "unavailable");
				const existing = [...(current?.brief.papers ?? []), ...(base?.papers ?? [])];
				const checkpoint = (brief: Brief) => update(c => {
					const incoming = brief.papers.filter(p => !c.excluded.includes(p.doi) && !existing.some(old =>
						p.checksum === old.checksum || p.id === old.id || (p.doi && p.doi.toLowerCase() === old.doi.toLowerCase())));
					if (incoming.length) {
						delete c.proposed;
						delete c.planTopics;
						delete c.preview;
						delete c.changes;
					}
					c.draft = mergeBrief(base, { ...brief, papers: incoming }, c.excluded);
					if (targeted) c.draft.unavailable = base?.unavailable;
				});
				const priorCoverage = [...(current?.brief.gaps ?? []), ...(base?.gaps ?? [])]
					.filter(g => g.stage === "coverage" && !g.reason.startsWith("No new verified")).map(g => g.reason);
				const brief = await deps.research({ goal, question, limit: batch?.limit ?? limit, existing, excludedDois: initial.excluded,
					checksOnly: targeted, leadChecks, retryGaps: base?.gaps, priorCoverage: [...new Set(priorCoverage)], signal, engine, usage, checkpoint,
					directory: courseDirectory(id), activity: value => update(c => { c.activity = value; }) });
				signal.throwIfAborted();
				checkpoint(brief);
				const draft = readCourse(id).draft!;
				verifyPapers(id, draft.papers);
				const unchanged = draft.papers.length === base?.papers.length;
				if (!current || !draft.papers.length || (targeted && unchanged && initial.proposed?.length)) {
					update(c => {
						c.status = "review";
						delete c.leadBatch;
						if (batch && unchanged) c.reviewNote = "No additional papers passed verification. See the source list and check details.";
						else if (draft.papers.length && unchanged) {
							c.reviewNote = task === "checks" ? "The retry added no new verified papers. Your earlier findings are shown below."
								: "This search added no new verified papers. Your earlier findings are shown below.";
						}
						c.activity = draft.papers.length ? "Research ready for review" : current ? "No new verified papers" : "No verified papers yet";
						delete c.task;
					});
					return;
				}
				update(c => { delete c.leadBatch; c.task = "plan"; c.status = "planning"; c.activity = "Comparing new evidence…"; });
			}
			const latest = readCourse(id);
			const brief = latest.draft!;
			const tree = current && ensureCourseSession(latest).tree;
			const base = current && tree && { ...current, lessons: courseTopics(tree) };
			const plan = await deps.plan({ goal, question, current: base, brief, engine, signal, usage });
			signal.throwIfAborted();
			update(c => {
				if (!base || !tree) {
					const paper = brief.papers.find(p => p.id === plan.openingPaperId);
					if (!paper || !plan.opening) throw new CourseError("The opening question has no supporting passage.", 409);
					publish(c, plan.topics);
					c.pendingPublication = { tree: courseTree(plan.topics), text: plan.opening + " " + citation(c, paper) };
				} else {
					c.status = "review";
					c.activity = "Review proposed changes";
					c.changes = plan.changes;
					c.proposed = plan.topics;
					c.preview = { version: base.version, tree };
					c.planTopics = base.lessons;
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
		if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 40) {
			throw new CourseError("Choose a limit between 1 and 40 papers.");
		}
		const c: CourseRecord = { id: "course_" + randomUUID(), goal: field(goal), limit, status: "searching",
			revision: 0, updated: "", progress: {}, usage: { tokens: 0, cost: 0 }, history: [], excluded: [], activity: "" };
		start(c, "research");
		return { course: publicCourse(readCourse(c.id)) };
	}

	function act(id: string, body: Record<string, unknown>): CourseResponse {
		const c = load(id);
		const { action } = body;
		if (action === "open" && body.lessonId === undefined && typeof body.revision === "number" &&
			Number.isSafeInteger(body.revision) && body.revision >= 0 && body.revision <= c.revision) {
			const chat = ensureCourseSession(c);
			return { course: publicCourse(c), chatId: chat.id };
		}
		const run = runs.get(id);
		const stoppingCurrentRun = action === "stop" && busy(c) && run && typeof body.revision === "number"
			&& Number.isSafeInteger(body.revision) && body.revision >= run.firstRevision && body.revision <= c.revision;
		if (body.revision !== c.revision && !stoppingCurrentRun) {
			throw new CourseError("This course changed. Refresh and review the latest version.", 409);
		}
		if ((action === "adjust" || action === "expand") && body.limit !== undefined) {
			if (typeof body.limit !== "number" || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 40)
				throw new CourseError("Choose a limit between 1 and 40 papers.");
			c.limit = body.limit;
		}
		if (action === "note" && c.current) {
			c.note = field(body.note, true);
		} else if (action === "stop" && busy(c)) {
			run?.controller.abort();
			runs.delete(id);
			c.status = "stopped";
			c.activity = "Stopped. Retry to use saved work.";
		} else if (action === "checkLeads" && (c.status === "review" || c.status === "ready")) {
			const source = c.status === "review" ? c.draft : c.current?.brief;
			const leads = source?.leads?.filter(p => p.availability !== "unavailable") ?? [];
			if (typeof body.limit !== "number" || !Number.isInteger(body.limit) || body.limit < 1 ||
				body.limit > Math.min(120, leads.length)) throw new CourseError("Check the number of saved titles.", 400);
			if (!c.draft) c.draft = { summary: "", papers: [], searches: [], gaps: [], conflicts: [], leads: source?.leads ?? [], checked: 0 };
			const ordered = [...leads].sort((a, b) => Number(b.availability === "ready") - Number(a.availability === "ready"));
			c.leadBatch = { limit: body.limit, dois: ordered.slice(0, body.limit).map(p => p.doi) };
			start(c, "leads");
			return { course: publicCourse(readCourse(id)) };
		} else if (action === "retryChecks" && c.status === "review" && publicCourse(c).draft?.retryCount) {
			start(c, "checks");
			return { course: publicCourse(readCourse(id)) };
		} else if (action === "retry" && c.status === "review" && c.draft?.papers.length === 0) {
			if (body.question !== undefined) {
				const focus = field(body.question, true);
				if (focus && focus !== c.question) {
					c.question = focus;
					delete c.draft;
				}
			}
			if (body.limit !== undefined) {
				if (typeof body.limit !== "number" || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 40) {
					throw new CourseError("Choose a limit between 1 and 40 papers.");
				}
				c.limit = body.limit;
			}
			start(c, "research");
			return { course: publicCourse(readCourse(id)) };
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
				draft.gaps = draft.gaps.filter(g => g.stage !== "coverage" && g.stage !== "comparison");
				delete c.reviewNote;
				if (!draft.papers.length) c.activity = "All papers excluded";
			}
			const question = field(body.question, true);
			if (question) {
				if (question !== c.question) {
					// A new focus may change relevance. Keep adopted findings, not old selection decisions.
					if (!draft.papers.length) delete c.draft;
					else {
						draft.gaps = draft.gaps.filter(g => g.stage === "coverage" || g.stage === "comparison");
						draft.leads = [];
						draft.checked = draft.papers.length;
					}
				}
				c.question = question;
				start(c, "research");
				return { course: publicCourse(readCourse(id)) };
			}
		} else if (action === "approve" && c.status === "review" && c.draft?.papers.length) {
			verifyPapers(id, c.draft.papers);
			if (c.current && c.proposed) {
				const chat = ensureCourseSession(c);
				if (isTurnRunning(chat.id) || compactionInFlight(chat.id)) throw new CourseError("Wait for the tutor to finish, then approve.", 409);
				if (c.preview?.version !== c.current.version || JSON.stringify(c.preview.tree) !== JSON.stringify(chat.tree)) {
					start(c, "plan");
					return { course: publicCourse(readCourse(id)) };
				}
				const tree = courseTree(c.proposed, chat.tree.version + 1);
				const additions = c.draft.papers;
				const changes = c.changes;
				if (!changes) throw new CourseError("The comparison is incomplete.", 409);
				publish(c, c.proposed);
				c.current.comparison = { text: changes, paperIds: additions.map(p => p.id) };
				c.pendingPublication = { tree, text: changes + " " + additions.map(p => citation(c, p)).join(" ") };
			} else if (!c.current) {
				start(c, "plan");
				return { course: publicCourse(readCourse(id)) };
			} else throw new CourseError("The comparison is incomplete.", 409);
		} else if (action === "decline" && c.current && !busy(c)) finishReview(c);
		else throw new CourseError("This action isn't available. Refresh the course.", 409);
		saveCourseWithPlan(c);
		return { course: publicCourse(c) };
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
		const folderId = params.get("folderId");
		if (folderId !== null) {
			if (!folderId) throw new CourseError("Select a folder.");
			let match: CourseRecord | undefined;
			for (const key of listCourseIds()) {
				const course = readCourse(key);
				if (course.folderId !== folderId) continue;
				if (match) throw new CourseError("Multiple courses use this folder. Delete a course from Saved courses.", 409);
				match = course;
			}
			return Response.json({ course: match ? publicCourse(match) : null });
		}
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

export function researchDelete(id: string, body: unknown) {
	return courseRequest(() => {
		if (!body || typeof body !== "object" || !("revision" in body)) throw new CourseError("Invalid course request.");
		return Response.json({ ok: true, ...deleteResearchCourse(id, body.revision, "mode" in body ? body.mode : undefined) });
	});
}

export function researchPaper(id: string, paperId: string, params: URLSearchParams) {
	return courseRequest(() => coursePaper(id, paperId, params));
}
