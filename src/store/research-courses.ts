import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { Course, Edition } from "../core/contracts/research-course.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export class CourseError extends Error {
	constructor(message: string, readonly status = 400) { super(message); }
}

export interface CourseRecord extends Course {
	history: Edition[];
	task?: "research" | "plan";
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

export function saveCourse(course: CourseRecord) {
	fs.mkdirSync(courseDirectory(course.id), { recursive: true });
	const next = { ...course, revision: course.revision + 1, updated: new Date().toISOString() };
	writeFileAtomicSync(manifest(course.id), JSON.stringify(next, null, "\t"));
	Object.assign(course, next);
}

export function publicCourse(record: CourseRecord): Course {
	const { history, task, excluded, ...course } = record;
	return course;
}
