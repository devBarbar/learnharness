/**
 * What the lessons themselves don't hold about the learner's progress, in
 * data/learning/:
 *
 *   time-YYYY-MM.jsonl   one line for each stretch of active study
 *   second-grades.json   answer id → the score of the second grading
 *   results.json         real exams, mocks and assignments the learner entered
 *
 * No question, answer or title is stored here. src/core/learning-proof.ts
 * reads all three together with the lessons.
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PATHS } from "../../config.ts";
import type { GradingCall, RealResult, SecondGrades, StudyStretch } from "../core/learning-proof.ts";
import { validTarget } from "../core/session-target.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";
import { fileStatKey } from "./fs-cache.ts";

const chatId = z.string().regex(/^[\w-]{1,128}$/);
/** A device reports about once a minute. Longer stretches can't be measured. */
export const studyStretch = z.object({
	seconds: z.number().int().min(1).max(120), where: z.enum(["session", "cards"]),
	device: z.enum(["desktop", "ipad", "iphone"]), chat: chatId.optional(),
});
export const newResult = z.object({
	name: z.string().trim().min(1).max(120), date: z.string().refine(validTarget),
	percent: z.number().min(0).max(100).optional(), passed: z.boolean().optional(),
}).refine(r => r.percent !== undefined || r.passed !== undefined);
const savedStretch = studyStretch.extend({ at: z.number().positive() });
const results = z.array(z.object({ id: z.uuid(), at: z.number(), date: z.string(), name: z.string(),
	percent: z.number().optional(), passed: z.boolean().optional() }));
const secondGrades = z.record(z.string(), z.object({ at: z.number(), rubric: z.number(), model: z.string(), tries: z.number(),
	score: z.number().min(0).max(100).optional(), chat: z.string(),
	calls: z.array(z.custom<GradingCall>(call => typeof call === "object" && call !== null && typeof (call as GradingCall).at === "number" && typeof (call as GradingCall).model === "string")).optional() }));

const folder = () => path.join(/* turbopackIgnore: true */ PATHS.data, "learning");
const file = (name: string) => path.join(folder(), name);
const month = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

function read<T>(name: string, schema: z.ZodType<T>, empty: T): T {
	let text: string;
	try { text = fs.readFileSync(file(name), "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
		throw error;
	}
	// A damaged file throws, so the next save can't replace it with less.
	return schema.parse(JSON.parse(text));
}

function write(name: string, value: unknown) {
	fs.mkdirSync(folder(), { recursive: true, mode: 0o700 });
	writeFileAtomicSync(file(name), JSON.stringify(value), { mode: 0o600 });
}

export const learningStore = {
	addStudy(stretch: StudyStretch) {
		fs.mkdirSync(folder(), { recursive: true, mode: 0o700 });
		fs.appendFileSync(file(`time-${month(stretch.at)}.jsonl`), JSON.stringify(savedStretch.parse(stretch)) + "\n", { mode: 0o600 });
	},
	/** Every stretch that ended after `since`, or nothing if study time was never
	 *  recorded. A line cut off by a crash is skipped. */
	readStudy(since = 0): StudyStretch[] | undefined {
		let names: string[];
		try { names = fs.readdirSync(folder()).filter(name => /^time-\d{4}-\d{2}\.jsonl$/.test(name)).sort(); }
		catch { return; }
		if (!names.length) return;
		const from = `time-${month(since)}.jsonl`;
		return names.filter(name => name >= from)
			.flatMap(name => fs.readFileSync(file(name), "utf8").split("\n")).flatMap(line => {
				try {
					const stretch = savedStretch.safeParse(JSON.parse(line));
					return stretch.success && stretch.data.at > since ? [stretch.data] : [];
				} catch { return []; }
			});
	},
	readSecond: () => read<SecondGrades>("second-grades.json", secondGrades, {}),
	writeSecond: (grades: SecondGrades) => write("second-grades.json", grades),
	readResults: () => read<RealResult[]>("results.json", results, []),
	writeResults: (list: RealResult[]) => write("results.json", results.parse(list)),
	statKey: () => ["second-grades.json", "results.json"].map(name => fileStatKey(file(name)) ?? "-").join("|"),
};
