export interface Passage {
	page: number;
	text: string;
	label?: string;
}

export interface Paper {
	id: string;
	title: string;
	doi: string;
	year: number;
	url: string;
	journal: string;
	kind: "study" | "review";
	reviewEvidence: string;
	format: "pdf" | "html" | "xml";
	checksum: string;
	accessed: string;
	finding: string;
	limitations: string;
	population: string;
	design: string;
	page: number;
	quote: string;
}

export interface Gap {
	title: string;
	reason: string;
	url?: string;
	stage?: "verification" | "search" | "selection" | "access" | "deferred" | "rejected" | "coverage" | "comparison";
	pmcid?: string;
	attempts?: number;
	question?: string;
}

export function isVerificationFailure(gap: Gap) {
	return gap.stage === "verification" || gap.reason === "Invalid independent evidence checker response";
}

export function isTemporaryAccessFailure(gap: Gap) {
	return gap.stage === "access" && /HTTP (429|5\d\d)|timed? ?out|fetch failed|couldn[’']t reach|ECONNRESET|EAI_AGAIN/i.test(gap.reason);
}

// Use one decision for the next run's queue and the advice shown on both clients.
export function canRetryCheck(gap: Gap) {
	if ((gap.attempts ?? 1) >= 2) return false;
	return gap.stage === "deferred" || isVerificationFailure(gap) || isTemporaryAccessFailure(gap);
}

export interface Lead {
	pmcid?: string;
	availability?: "ready" | "unavailable";
	doi: string;
	title: string;
}

export interface Brief {
	checkWarning?: string;
	retryCount?: number;
	leads?: Lead[];
	checked?: number;
	unavailable?: string[];
	summary: string;
	papers: Paper[];
	gaps: Gap[];
	searches: string[];
	conflicts: string[];
}

export interface Lesson {
	id: string;
	title: string;
	goal: string;
	paperIds: string[];
	requires: string[];
}

interface ApprovedComparison {
	text: string;
	paperIds: string[];
}

export interface Edition {
	comparison?: ApprovedComparison;
	version: number;
	brief: Brief;
	lessons: Lesson[];
}

export interface Progress {
	chatId: string;
	done: boolean;
	note: string;
}

export interface Course {
	chatId?: string;
	note?: string;
	emptyReason?: string;
	costPerCheck?: number;
	reviewNote?: string;
	id: string;
	goal: string;
	revision: number;
	updated: string;
	limit: number;
	status: "searching" | "review" | "planning" | "ready" | "failed" | "stopped";
	activity: string;
	error?: string;
	usage: { tokens: number; cost: number };
	folderId?: string;
	current?: Edition;
	draft?: Brief;
	planTopics?: Lesson[];
	proposed?: Lesson[];
	changes?: string;
	question?: string;
	progress: Record<string, Progress>;
	lastLesson?: string;
}

export interface CourseBinding {
	courseId: string;
	lessonId?: string;
}

export function isCourseHistory(binding?: CourseBinding): boolean {
	return binding?.lessonId !== undefined;
}

export interface CourseContext {
	comparison?: ApprovedComparison;
	courseId: string;
	version: number;
	goal: string;
	topics: Lesson[];
	activeId?: string;
	papers: Paper[];
	handoff: string;
	passages: Record<string, Passage[]>;
}

export type CourseAction =
	| { action: "stop" | "approve" | "decline" | "retryChecks" }
	| { action: "checkLeads"; limit: number }
	| { action: "retry"; limit?: number; question?: string }
	| { action: "adjust"; limit?: number; question: string; exclude: string[] }
	| { action: "expand"; limit?: number; question: string }
	| { action: "open" }
	| { action: "note"; note: string };

export interface CourseResponse {
	course: Course;
	chatId?: string;
}
