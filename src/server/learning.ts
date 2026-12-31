import { randomUUID } from "node:crypto";
import { z } from "zod";
import { newResult, studyStretch } from "../store/learning.ts";
import { stores } from "./stores.ts";

const change = z.discriminatedUnion("action", [
	studyStretch.extend({ action: z.literal("study-time") }),
	newResult.safeExtend({ action: z.literal("add-result") }),
	z.object({ action: z.literal("remove-result"), id: z.uuid() }),
]);
export const learningActions = ["study-time", "add-result", "remove-result"];

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** Study time and real results, from the desktop and from paired devices alike. */
export function changeLearning(body: unknown) {
	const parsed = change.safeParse(body);
	if (!parsed.success) return json({ error: "Enter a name, a date and a score from 0 to 100, or whether you passed." }, 400);
	const { learningStore } = stores, now = Date.now();
	try {
		if (parsed.data.action === "study-time") {
			const { seconds, where, device, chat } = parsed.data;
			learningStore.addStudy({ at: now, seconds, where, device, chat });
		} else if (parsed.data.action === "add-result") {
			const { name, date, percent, passed } = parsed.data;
			learningStore.writeResults([...learningStore.readResults(), { id: randomUUID(), at: now, name, date, percent, passed }]);
		} else {
			const { id } = parsed.data;
			learningStore.writeResults(learningStore.readResults().filter(r => r.id !== id));
		}
		return json({ ok: true });
	} catch (error) {
		console.error("[learning] Could not save:", error);
		return json({ error: "Couldn’t save. Try again." }, 500);
	}
}
