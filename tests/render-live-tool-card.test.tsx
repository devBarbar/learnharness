/**
 * The LIVE tool-input card (owner, streaming round 2026-10-01): what a
 * tool call looks like while the agent writes it — Braille spinner +
 * shimmered activity label in the header (the retired bottom line's
 * text, one glimmer recipe), the streaming input watchable on expand.
 * These pins hold the working-state grammar on the card.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ToolPartRenderer } from "../components/plugin-renderers.tsx";
import { projectView } from "../src/core/view.ts";
import { assistedPractice } from "./helpers/session-query-fixtures.ts";
import { LiveToolCard } from "../components/artifacts/live-tool-card.tsx";

function part(tool: string, input: unknown) {
	return { type: `tool-${tool}`, toolCallId: "c1", state: "input-streaming", input };
}

describe("LiveToolCard (the working-state grammar)", () => {
	it("never renders the model solution or raw arguments while a problem streams", () => {
		const message = assistedPractice.messages[0]!;
		const view = projectView([message], { inFlight: true, streamingIds: new Set([message.id]), executions: new Map() });
		const problem = view.flatMap(m => m.parts).find(part => part.type === "tool-problem")!;
		assert.equal(problem.state, "input-streaming");
		const html = renderToStaticMarkup(<ToolPartRenderer part={problem} />);
		assert.match(html, /braille-spinner/);
		assert.doesNotMatch(html, /modelSolution|outer rate|<details|<pre/);
	});
	it("keeps an interrupted drill out of the transcript and hides linked reasoning", () => {
		const pose = assistedPractice.messages[0]!;
		assert.ok(pose.role === "assistant");
		const aborted = { ...pose, stopReason: "aborted" as const };
		const task = projectView([aborted]).flatMap(m => m.parts).find(p => p.type === "tool-problem")!;
		assert.equal(task.input, undefined);
		assert.equal(renderToStaticMarkup(<ToolPartRenderer part={task} />), "");
		const thought = { ...pose, content: [{ type: "thinking" as const, thinking: "Secret worked case" }] };
		assert.match(JSON.stringify(projectView([thought])), /Secret worked case/);
		for (const kind of ["coach", "attempt", "drill"]) {
			const marker = { role: "custom" as const, customType: "graph-context" as const, display: false, id: "marker", timestamp: 1,
				content: "Draft", details: { goalId: "linked", kind } };
			assert.doesNotMatch(JSON.stringify(projectView([marker, thought])), /Secret worked case/);
		}
	});
	it("shows no verdict or solution until grading succeeds", () => {
		const messages = structuredClone(assistedPractice.messages);
		const call = messages[5]!;
		const ack = messages[6]!;
		assert.ok(call.role === "assistant" && ack.role === "toolResult");
		const pending = messages.slice(0, 6);
		const live = { inFlight: true, streamingIds: new Set([call.id]), executions: new Map() };
		const find = (view: ReturnType<typeof projectView>) => view.flatMap(m => m.parts).find(p => p.type === "tool-conclude")!;
		const streaming = find(projectView(pending, live));
		assert.match(renderToStaticMarkup(<ToolPartRenderer part={streaming} />), /braille-spinner/);
		live.executions.set(ack.toolCallId, { isError: false });
		for (const part of [streaming, find(projectView(pending, live)), find(projectView(pending)),
			find(projectView([...pending, { ...ack, isError: true }]))]) {
			assert.equal(part.reveal, undefined);
			assert.equal(part.input, undefined);
			assert.equal(part.problemInput, undefined);
			assert.doesNotMatch(renderToStaticMarkup(<ToolPartRenderer part={part} />), /outer rate|after a cue|<details|<pre|Concluded/);
		}
		assert.match(String(find(projectView(messages)).reveal), /outer rate/);
	});
	it("spinner + shimmered activity label + headline arg, input on expand", () => {
		const html = renderToStaticMarkup(<LiveToolCard part={part("read", { path: "notes.md" }) as never} />);
		assert.match(html, /data-testid="live-tool-card"/);
		assert.match(html, /data-testid="braille-spinner"/);
		// the label names the ACTUAL tool (the old bottom line's text)
		assert.match(html, /Reading a file…/);
		// the headline argument rides the header
		assert.match(html, /notes\.md/);
		// the streaming input is shown in the expandable body
		assert.match(html, /Input \(streaming\)/);
		assert.match(html, /notes\.md/);
	});

	it("unknown tools stay generic; jobs get their dispatch labels", () => {
		assert.match(renderToStaticMarkup(<LiveToolCard part={part("mystery_tool", {}) as never} />), /Working…/);
		assert.match(
			renderToStaticMarkup(<LiveToolCard part={part("research", { query: "x" }) as never} />),
			/Dispatching research…/,
		);
	});

	it("no input yet renders a placeholder, not an empty pre", () => {
		const html = renderToStaticMarkup(<LiveToolCard part={part("grep", undefined) as never} />);
		assert.match(html, /<pre[^>]*>…<\/pre>/);
	});
});
