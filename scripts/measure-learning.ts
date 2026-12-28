/**
 * How much stays: checks solved without help after at least a day, out of all
 * counted checks after at least a day. Uses the same rules as the app's
 * Progress view (src/core/session-progress.ts).
 *
 *   npx tsx scripts/measure-learning.ts --data <dir> --from 2026-12-28 --to 2027-01-11
 *
 * Both days are included, in this computer's time zone. Without --to it counts
 * until now. Reads <dir>/chats and writes nothing. Prints numbers only, never
 * titles, questions or answers.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { lessonChecks, type Check } from "../src/core/retention.ts";
import { byTopic, checkpointQueue, comparable, progression, returningTopic } from "../src/core/session-progress.ts";

const day = 86_400_000;

function fail(message: string): never {
	console.error(message + "\nUsage: npx tsx scripts/measure-learning.ts --data <dir> --from YYYY-MM-DD [--to YYYY-MM-DD]");
	process.exit(1);
}

function midnight(value: string, name: string, days = 0) {
	const [year, month, date] = value.split("-").map(Number);
	const at = new Date(year!, month! - 1, date!);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || at.getMonth() !== month! - 1 || at.getDate() !== date) fail(`${name} needs a day like 2026-12-28.`);
	at.setDate(at.getDate() + days);
	return at.getTime();
}

function options() {
	try { return parseArgs({ options: { data: { type: "string" }, from: { type: "string" }, to: { type: "string" } } }).values; }
	catch { return fail("Unknown option."); }
}

const { data, from: first, to: last } = options();
if (!data || !first) fail("Name the data folder and the first day.");
const from = midnight(first, "--from"), end = Math.min(last ? midnight(last, "--to", 1) : Infinity, Date.now());
if (from >= end) fail("The range is empty.");

let files: string[] = [];
try { files = fs.readdirSync(path.join(data, "chats")).filter(name => name.endsWith(".json")); }
catch { fail("There is no chats folder in there."); }

const count = () => ({ all: 0, solved: 0 });
const add = (to: ReturnType<typeof count>, c: Check) => { to.all++; if (c.grade === "independent") to.solved++; };
const later = count(), after = count(), afterDay = count();
let lessons = 0, unreadable = 0, waiting = 0;
const taken = { apply: 0, later: 0, start: 0 };

for (const file of files) {
	let chat: ChatRecord, checks: Check[];
	try {
		chat = JSON.parse(fs.readFileSync(path.join(data, "chats", file), "utf8"));
		if (chat.kind === "practice" || chat.course || !chat.messages.length) continue;
		// What happened after the range can't change what was due in it.
		checks = lessonChecks(chat, undefined, true).filter(c => c.at < end);
	} catch { unreadable++; continue; } // The error itself may quote the file.
	lessons++;
	const inRange = (c: Check) => c.at >= from;
	for (const history of byTopic(checks).values()) {
		const { first: start, afterPractice, accepted, delayed } = progression(history);
		for (const [check, gap] of delayed) if (gap >= day && inRange(check)) add(later, check);
		if (start && afterPractice && inRange(start)) {
			add(after, start);
			const before = history.slice(0, history.indexOf(start)).findLast(c => !c.skipped);
			if (before && start.posed - before.at >= day) add(afterDay, start);
		}
		// The first task of a new topic opens the lesson. It was never due.
		history.forEach((c, i) => {
			if (!c.checkpoint || c.skipped || !inRange(c) || (comparable(c) && !accepted.has(c))) return;
			if (c.checkpoint !== "start") taken[c.checkpoint === "apply" ? "apply" : "later"]++;
			else if (history.slice(0, i).some(p => !p.skipped)) taken.start++;
		});
	}
	const current = checks.filter(c => chat.tree?.nodes.some(n => n.id === c.nodeId));
	const open = new Set(checkpointQueue(chat, current, end).filter(c => c.due <= end && (c.stage !== "start" || c.afterPractice)).map(c => c.nodeId));
	const back = returningTopic(chat, current, end);
	if (back) open.add(back.nodeId);
	waiting += open.size;
}

const share = ({ all, solved }: ReturnType<typeof count>) => all ? `${solved} of ${all} (${Math.round(100 * solved / all)}%)` : "none yet";
console.log(`${first} to ${last ?? "now"}, ${lessons} lessons${unreadable ? `, ${unreadable} files could not be read` : ""}

Solved unaided after at least a day    ${share(later)}
Due checks taken                       ${taken.apply + taken.later + taken.start}, ${waiting} still waiting at the end
  application, often the same day      ${taken.apply}
  follow-up or final                   ${taken.later}
  first check after practice           ${taken.start}
First checks after practice            ${share(after)}
  of these after at least a day        ${share(afterDay)}`);
