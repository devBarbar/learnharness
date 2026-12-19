import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { PlanTree } from "../core/contracts/plan.ts";
import { canRetryCheck, isTemporaryAccessFailure, isVerificationFailure, type Brief, type Course, type Edition } from "../core/contracts/research-course.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export class CourseError extends Error {
	constructor(message: string, readonly status = 400) { super(message); }
}

export interface CourseRecord extends Course {
	preview?: { version: number; tree: PlanTree };
	pendingPublication?: { tree: PlanTree; text: string };
	history: Edition[];
	task?: "research" | "checks" | "plan" | "leads";
	leadBatch?: { dois: string[]; limit: number };
	excluded: string[];
}

const validId = /^course_[a-f0-9-]{36}$/;

export function courseDirectory(id: string) {
	if (!validId.test(id)) throw new CourseError("Unknown course.", 404);
	return path.join(/* turbopackIgnore: true */ PATHS.courses, id);
}

function manifest(id: string) {
	return path.join(/* turbopackIgnore: true */ courseDirectory(id), "course.json");
}

export function readCourse(id: string): CourseRecord {
	const file = manifest(id);
	if (!fs.existsSync(file)) throw new CourseError("Course not found.", 404);
	if (!fs.lstatSync(courseDirectory(id)).isDirectory()) throw new CourseError("Invalid course directory.", 409);
	const record: CourseRecord = JSON.parse(fs.readFileSync(file, "utf8"));
	if (record.id !== id || !Array.isArray(record.history)) throw new CourseError("Invalid course record.", 409);
	return record;
}

export function listCourseIds() {
	if (!fs.existsSync(PATHS.courses)) return [];
	return fs.readdirSync(PATHS.courses, { withFileTypes: true })
		.filter(d => d.isDirectory() && validId.test(d.name) && fs.existsSync(manifest(d.name)))
		.map(d => d.name);
}

function removeCourseContents(directory: string) {
	for (const file of fs.readdirSync(/* turbopackIgnore: true */ directory)) {
		if (file !== "course.json") fs.rmSync(path.join(directory, file), { recursive: true });
	}
}

export function deleteCourseFiles(id: string) {
	const directory = courseDirectory(id);
	removeCourseContents(directory);
	fs.unlinkSync(manifest(id));
	fs.rmdirSync(directory);
}

export function saveCourse(course: CourseRecord) {
	fs.mkdirSync(courseDirectory(course.id), { recursive: true });
	const next = { ...course, revision: course.revision + 1, updated: new Date().toISOString() };
	writeFileAtomicSync(manifest(course.id), JSON.stringify(next, null, "\t"));
	Object.assign(course, next);
}

function waitingForJournal(brief: Brief) {
	const count = brief.gaps.filter(g => g.stage === "deferred").length;
	if (!count) return;
	const failed = brief.gaps.filter(g => g.stage !== "deferred" && canRetryCheck(g)).length;
	const retry = failed ? failed + (failed === 1 ? " check needs a retry. " : " checks need a retry. ") : "";
	return "OpenAlex was unavailable. " + retry + (count === 1 ? "1 paper is" : count + " papers are") + " still waiting for a journal check.";
}

function emptyReason(record: CourseRecord) {
	const brief = record.draft!;
	if (record.activity === "All papers excluded") return "You excluded every paper. A new search will skip those titles.";
	if (brief.searches.length && brief.searches.every(s => s.endsWith(" · failed")))
		return "Your PC couldn’t reach any search service. Check the connection and try again.";
	const waiting = waitingForJournal(brief);
	if (waiting) return waiting + " Search again to continue.";
	const incomplete = brief.gaps.filter(isVerificationFailure);
	const rejected = brief.gaps.filter(g => g.stage === "rejected").length;
	const access = brief.gaps.filter(g => g.stage === "access");
	const retryable = brief.gaps.some(canRetryCheck);
	const exhausted = (access.some(isTemporaryAccessFailure) || incomplete.length > 0) && !retryable;
	const skip = "Papers that failed twice will be skipped unless you change the focus.";
	if (rejected && (access.length || incomplete.length)) {
		const counts = [rejected + " didn’t support a finding", access.length && access.length + " failed access or publication checks",
			incomplete.length && incomplete.length + " couldn’t be verified"].filter(Boolean);
		return counts.join(" · ") + ". " + (retryable ? "Search again to retry incomplete checks." : exhausted ? skip : "Try a different focus.");
	}
	if (incomplete.some(canRetryCheck)) return "We found research but couldn’t verify the evidence. Search again to retry the checks.";
	if (access.some(g => canRetryCheck(g) && /couldn’t reach OpenAlex/i.test(g.reason)))
		return "OpenAlex was unavailable for journal checks. Search again to retry later.";
	if (access.some(canRetryCheck)) return "A publication service was temporarily unavailable. Search again to retry the checks.";
	if (brief.gaps.some(g => g.stage === "search" || g.stage === "selection"))
		return "Part of the search failed. Try again or change your question.";
	if (incomplete.length) return "Verification failed twice. Another search will skip those papers unless you change the focus.";
	if (exhausted) return "The publication service failed twice. Another search will skip those papers unless you change the focus.";
	if (access.length) return "We couldn’t confirm access or publication details for some papers. Try a broader focus.";
	if (rejected) return (rejected === 1 ? "The paper we read" : "The " + rejected + " papers we read") +
		" didn’t support a finding for this question. Try a different focus.";
	if (brief.leads?.length) return "We found possible sources but no verified full text. Explore the titles below or search again.";
	return "No eligible full texts yet. Try a broader question or search again.";
}

export function publicCourse(record: CourseRecord): Course {
	const { history, task, excluded, leadBatch, preview, pendingPublication, ...course } = record;
	if (course.status === "review" && course.draft?.papers.length === 0) {
		course.emptyReason = emptyReason(record);
		const checked = new Set(course.draft.gaps.filter(g => (g.stage !== "deferred" || g.attempts) && g.url?.startsWith("https://doi.org/")).map(g => g.url!.toLowerCase())).size;
		if (course.draft.checked === undefined && checked) course.draft = { ...course.draft, checked };
	}
	if (course.draft?.papers.length) {
		const gaps = course.draft.gaps;
		const interrupted = gaps.filter(isTemporaryAccessFailure);
		const waiting = waitingForJournal(course.draft);
		if (waiting || interrupted.length || gaps.some(isVerificationFailure)) {
			const checkWarning = waiting ?? (interrupted.some(g => /couldn’t reach OpenAlex/i.test(g.reason))
				? "OpenAlex was unavailable for some journal checks. Only verified findings are included."
				: interrupted.length ? "A publication service was unavailable for some papers. Only verified findings are included."
				: "Some checks failed. Only verified findings are included.");
			const retryCount = Math.min(course.limit, new Set(gaps.filter(g => canRetryCheck(g) && g.url?.startsWith("https://doi.org/"))
				.map(g => g.url!.toLowerCase())).size);
			const warning = retryCount ? checkWarning : checkWarning + " Papers that failed twice will be skipped. " +
				(course.current ? "Keep the current course and ask a new question to check them again." : "Change the focus to check them again.");
			course.draft = { ...course.draft, checkWarning: warning, retryCount };
		}
	}
	const checked = (course.current?.brief.checked ?? 0) + (course.draft?.checked ?? 0);
	if (checked && course.usage.cost > 0) course.costPerCheck = course.usage.cost / checked;
	return course;
}
