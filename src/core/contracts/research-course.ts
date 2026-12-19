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
	format: "pdf" | "html";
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
}

export interface Brief {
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

export interface Edition {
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
	proposed?: Lesson[];
	changes?: string;
	question?: string;
	progress: Record<string, Progress>;
	lastLesson?: string;
}

export interface CourseBinding {
	courseId: string;
	lessonId: string;
}

export interface LessonContext {
	courseId: string;
	version: number;
	lesson: Lesson;
	papers: Paper[];
	handoff: string;
	passages: Record<string, Passage[]>;
}

export type CourseAction =
	| { action: "stop" | "retry" | "approve" | "decline" }
	| { action: "adjust"; question: string; exclude: string[] }
	| { action: "expand"; question: string }
	| { action: "open"; lessonId: string }
	| { action: "progress"; lessonId: string; done: boolean; note: string };

export interface CourseResponse {
	course: Course;
	chatId?: string;
	opening?: string;
}
