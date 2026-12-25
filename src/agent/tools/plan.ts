import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { derivePlanStatusesLh, type PlanTree } from "../../core/contracts.ts";
import type { ChatStore } from "../../core/ports.ts";
import { createTree, PlanTreeError } from "../../core/plan-tree.ts";
import { parseMermaidPlan } from "./mermaid-plan.ts";
import { lessonChecks } from "../../core/retention.ts";

/** The binding-id reminder riding plan_init's slim content (owner,
 *  2026-10-09): plan_init is the exact moment the node ids become
 *  load-bearing — every later quiz/explain call must reference one. The
 *  field-drop incidents (tools_fails_2) showed the turn's tail is where
 *  discipline slips; the reminder lands right there. */
const PLAN_NODE_IDS_REMINDER =
	"These are the plan's node ids — the only valid nodeId values for every quiz and explain call from here on. Reference them exactly.";

export function planResult(tree: PlanTree) {
	return {
		text: JSON.stringify({ ok: true, nodeIds: tree.nodes.map(n => n.id), reminder: PLAN_NODE_IDS_REMINDER }),
		details: { ok: true, tree },
	};
}

/** What the plan tools close over (the plan-tree half of the tool context). */
export interface PlanToolContext {
	coursePlan?: { tree?: PlanTree; paperIds: () => string[] };
	chatId: string;
	/** The storage port plan tools persist through. */
	chatStore: ChatStore;
}

/**
 * The plan tool — AUTHOR-ONCE protocol (2026-09-03 design pass): the teacher
 * WRITES the map and never tracks progress. One tool, plan_init, takes the
 * whole dependency map as a mermaid `graph TD` block:
 *
 *   - call it ONCE right after the probe concludes, to present the map (the
 *     LEARNER'S ACCEPTANCE of the presented plan, not this call, ends
 *     planning — docs/archive/probe-teach-split.md §4)
 *   - statuses (current / visited / upcoming) are DERIVED from the quiz
 *     nodeId tags the teacher fires (contracts.ts derivePlanStatuses) — the
 *     teacher never declares them, and there is no "done" bookkeeping
 *   - re-call it any time the map is wrong: the new block replaces the tree
 *     wholesale. Node slugs are permanent — the map tracks nothing between
 *     rewrites
 *   - checks name the node they assess (quiz nodeId, validated against the
 *     live tree at the call boundary) — that tag is the only thing statuses
 *     derive from
 *
 * The former mutation tools (add/update/remove node/edge, set_current,
 * mark_done) are gone by design: restructuring is a rewrite, tracking is
 * derived. SERVER-SIDE with execute: parse → validate → persist. The
 * result is CONTEXT-SLIM (owner, context diet 2026-10-09): the model
 * WROTE the mermaid one message ago, so content never echoes the tree —
 * it carries the validated nodeIds + the binding-nodeId reminder (the
 * exact moment the ids become load-bearing); `details` keeps the full
 * tree for the record and the plan popup (latestTree reads it — the
 * agent-invisible channel, serializer-verified).
 */
const planInitInput = Type.Object({
	mermaid: Type.String({
		minLength: 1,
		description:
			"A mermaid graph block (any direction), e.g.:\ngraph TD\n  primitives[Number primitives] --> operators[Arithmetic operators] --> expressions[Evaluating expressions]\n" +
			"The only strict rule: ids are permanent lowercase slugs (a-z, 0-9, hyphens/underscores) — checks reference them via nodeId. " +
			"Titles are free single-line text; `-->` means 'from = prerequisite' (chains fine); no subgraphs, styles, or classes.",
	}),
});

export function planTools(ctx: PlanToolContext): Record<string, AgentTool<any>> {
	return {
		plan_init: {
			name: "plan_init",
			label: "plan_init",
			description: ctx.coursePlan
				? "Adapt the existing research course only if needed. Send the entire map as mermaid. Preserve permanent topic IDs, visited topics and unrelated branches. Never ask for a second approval."
				: "Write or REWRITE this session's plan map — the dependency graph the learner follows live in the plan window. " +
				"Call once right after the probe concludes, to present the map; re-call whenever the map is wrong. Keep all previously assessed topics and their IDs when replacing the tree. " +
				"A mermaid graph block (any direction): one node per line (`slug[Short Title]` — slugs are permanent lowercase ids: a-z, 0-9, hyphens/underscores), " +
				"`-->` edges meaning 'from must be understood before to' (chains fine). For ordinary multi-concept lessons aim for 5–15 nodes, one main reasoning step per node. For invention, group the proposal, testing its limits and the follow-up check in ONE node. Keep solutions out of labels and slugs. " +
				"Every check you fire names the node it assesses via `nodeId`; where the lesson stands derives from those tags.",
			parameters: planInitInput,
			execute: serverExecute("plan_init", planInitInput, async ({ mermaid }) => {
				const { chatId, chatStore } = ctx;
				const record = chatStore.getChat(chatId);
				if (!record) return { ok: false, error: `Chat not found: ${chatId}` };

				const parsed = parseMermaidPlan(mermaid);
				if (!parsed.ok || !parsed.plan) {
					// The parser collects every problem; the teacher fixes and retries.
					// No tree echo — the model needs the problems, not a restatement of
					// the map it is rewriting (owner, context diet 2026-10-09).
					return { ok: false, error: parsed.problems.join("\n") };
				}
				try {
					// createTree validates the structure (duplicate ids, missing
					// edge endpoints, self-loops, cycles → PlanTreeError).
					const next = createTree(parsed.plan.nodes, parsed.plan.edges);
					if (ctx.coursePlan) {
						const prior = ctx.coursePlan.tree ?? record.tree;
						const papers = ctx.coursePlan.paperIds();
						if (!papers.length) return { ok: false, error: "Cite the passages supporting the change." };
						if (prior) {
							const { current, visited } = derivePlanStatusesLh(prior, record.messages);
							if ([...visited, current].some(id => id && !next.nodes.some(n => n.id === id))) {
								return { ok: false, error: "Keep visited topics and their IDs." };
							}
						}
						for (const node of next.nodes) {
							const old = prior?.nodes.find(n => n.id === node.id);
							if (old?.title === node.title && old.paperIds?.length) Object.assign(node, old);
							else node.paperIds = [...new Set([...(old?.paperIds ?? []), ...papers])];
						}
						next.version = (prior?.version ?? 0) + 1;
						ctx.coursePlan.tree = next;
					} else {
						// Checkpoints intentionally do not move the map cursor. Protect
						// their IDs too, even with an answer still awaiting a grade.
						const removed = new Set(record.tree?.nodes.map(n => n.id));
						for (const n of next.nodes) removed.delete(n.id);
						const lost = removed.size && lessonChecks(record).find(c => !c.skipped && removed.has(c.nodeId));
						if (lost) return { ok: false, error: "Keep assessed topics and their original IDs, including " + lost.nodeId + "." };
						chatStore.saveTree(chatId, next);
					}
					return planResult(next);
				} catch (err) {
					if (err instanceof PlanTreeError) return { ok: false, error: err.message };
					throw err;
				}
			}),
		},
	};
}
