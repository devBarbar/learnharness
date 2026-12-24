import { randomUUID } from "node:crypto";
import { goalAction, goalPrompt, goalView, type Goal, type GoalView, type GoalLibrary, type GoalsResponse } from "../core/performance.ts";
import { newGraphContextMessage } from "../core/native-messages.ts";
import { inspectSources, invalidSources } from "./lesson-sources.ts";
import { goalHome, placeSession } from "./session-filing.ts";
import { sideChats } from "./side-chat.ts";
import { runningTurn } from "./turn-runs.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { compactionInFlight } from "./compaction.ts";
import { stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";

function view(goal: Goal) {
	return goalView(goal, id => {
		const chat = stores.chatStore.getChat(id);
		return chat && { ...chat, messages: projectNativePoseMessages(chat), sideChats: sideChats.snapshot(id) };
	}, Date.now(), id => runningTurn(id)?.goalProse?.() ?? []);
}

// Draft creation and the actual problem can be days apart, across devices.
export function exposedGoalTasks(id: string) {
	const goal = stores.performanceStore.read().goals.find(g => g.id === id);
	if (!goal) return [];
	return view(goal).exposures.map(e => e.text);
}

// Today must honor the same cross-session evidence as the goal. Key by
// chat and verdict time so later practice in that chat stays independent.
export function goalAssessments() {
	const attempts = new Map<string, GoalView["attempts"][number]>();
	try {
		for (const goal of stores.performanceStore.read().goals) {
			for (const a of view(goal).attempts) if (a.chatId) attempts.set(a.chatId, a);
		}
	} catch { /* An unreadable optional library must not block other study history. */ }
	return attempts;
}

function snapshot(state: GoalLibrary): GoalsResponse {
	return { revision: state.revision, goals: state.goals.map(goal => {
		const { exposed: _privateStatements, exposures: _privateExamples, ...summary } = view(goal);
		return summary;
	}) };
}

function json(data: GoalsResponse | { error: string }, status = 200) {
	return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

// Availability is transient. A disconnected drive must not hide goal history.
async function withAvailability(data: GoalsResponse) {
	await Promise.all(data.goals.map(async goal => {
		if (!goal.sources?.length) return;
		try {
			goal.unavailable = (await inspectSources(goal.sources, goal.sources)).unavailable;
		} catch { goal.unavailable = goal.sources.map(item => item.path); }
	}));
	return json(data);
}

export function readGoals() {
	try { return withAvailability(snapshot(stores.performanceStore.read())); }
	catch { return json({ error: "Couldn’t read performance goals. Check the Mac host." }, 500); }
}

export async function changeGoals(body: unknown) {
	const input = goalAction.safeParse(body);
	if (!input.success) return json({ error: input.error.issues.some(issue => issue.path[0] === "sources")
		? "Choose up to 64 valid files or folders." : "Check required fields, text lengths and retry days (1–365)." }, 400);
	const action = input.data;
	let chatId: string | undefined;
	let home: string | undefined;
	try {
		const state = stores.performanceStore.read();
		if (action.revision !== state.revision) return json({ error: "Goals changed. Refresh before trying again." }, 409);
		const selected = action.op === "create" ? randomUUID() : action.id;
		const previous = state.goals.find(g => g.id === selected)?.sources ?? [];
		const requested = action.op === "start" ? previous :
			action.op === "create" || action.op === "sources" ? action.sources ?? [] : [];
		let sources = requested;
		if (requested.length) {
			const checked = await inspectSources(requested, previous, action.op !== "start");
			if (checked.rejected.length) return invalidSources(checked.rejected);
			sources = checked.sources;
			// Keep the final revision check through publication synchronous.
			if (stores.performanceStore.read().revision !== state.revision)
				return json({ error: "Goals changed. Refresh before trying again." }, 409);
		}
		if (action.op === "create") {
			const { task, conditions, criteria, days } = action;
			state.goals.unshift({ id: selected, task, conditions, criteria, days, sources, attempts: [], sessions: [] });
		} else {
			const goal = state.goals.find(g => g.id === selected);
			if (!goal) return json({ error: "Goal unavailable. Refresh your goals." }, 404);
			if (action.op === "sources") goal.sources = sources;
			if (action.op === "remove") state.goals = state.goals.filter(g => g !== goal);
			if (action.op === "skip") {
				if (isTurnRunning(action.chatId) || compactionInFlight(action.chatId))
					return json({ error: "Wait for the tutor to finish, then refresh." }, 409);
				if (view(goal).pending !== action.chatId) return json({ error: "Task changed. Refresh first." }, 409);
				goal.sessions.find(link => link.chatId === action.chatId)!.skipped = true;
			}
			if (action.op === "log") {
				const { strategy, evidence, result } = action;
				goal.attempts.push({ id: randomUUID(), at: Date.now(), strategy, evidence, result });
			}
			if (action.op === "start") {
				const { kind, focus, strategy } = action;
				const current = view(goal);
				if (kind === "attempt" && current.pending) return json({ ...snapshot(state), selected, chatId: current.pending });
				if (kind === "drill" && !focus && !current.attempts.some(a => a.result === "missed" || a.result === "assisted"))
					return json({ error: "Name the step to drill." }, 400);
				const strong = stores.settingsStore.readSettings()?.models?.strong;
				home = goalHome(goal);
				// These keep their names. Any word from the tutor before an attempt
				// is done counts as help, so only coaching can still be filed.
				const chat = stores.chatStore.createChat((kind === "coach" ? "Coaching" : kind === "drill" ? "Drill" : "Whole task") + " · " + goal.task.slice(0, 100),
					kind === "coach" ? undefined : "practice", undefined, sources, undefined, kind === "coach" && !home ? ["folder"] : []);
				chatId = chat.id;
				const link = { chatId, at: Date.now(), kind, strategy, focus };
				const prompt = goalPrompt(current, link);
				const marker = newGraphContextMessage([], []);
				marker.display = false;
				marker.content = prompt.content;
				marker.details = { starter: prompt.starter, goalId: goal.id, kind, previous: prompt.previous };
				stores.chatStore.saveMessages(chatId, [marker]);
				if (strong?.model) stores.chatStore.saveSettings(chatId, {
					model: { provider: strong.model.provider, id: strong.model.id }, thinkingLevel: strong.thinkingLevel,
				});
				goal.sessions.push(link);
			}
		}
		state.revision = randomUUID();
		const result = { ...snapshot(state), selected, chatId };
		stores.performanceStore.write(state);
		if (chatId && home) {
			// The session is saved. Its place in the library must not undo that.
			try { placeSession(chatId, home); }
			catch (error) { console.error(`[chat ${chatId}] could not file the session:`, error); }
		}
		return chatId ? json(result) : withAvailability(result);
	} catch {
		if (chatId) stores.chatStore.deleteChat(chatId);
		return json({ error: "Couldn’t save your goal. Check the Mac host and refresh." }, 500);
	}
}
