import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { activeProblemOf, sendToUserText, type LhMessage } from "../../core/native-messages.ts";
import { displayedReference } from "../../core/practice-evidence.ts";
import type { TurnWireEvent } from "./ui-stream.ts";

type Prose = { text: string; visibleThrough: [number, number][] };
type Frame = { timestamp: number; parts: Map<number, Prose>; at: number };

// Providers timestamp the request, sometimes long before any words arrive.
// Keep only offsets at visible updates, never a copy of every partial answer.
export class GoalVisibility {
	private frames: Frame[] = [];
	private current?: Frame;
	private delivered = new Map<string, number>();
	private toolProse: Prose[] = [];
	private solution: unknown;

	constructor(history: readonly LhMessage[] = []) {
		const input = activeProblemOf(history)?.input as { modelSolution?: unknown } | undefined;
		this.solution = input?.modelSolution;
	}

	private show(text: unknown, at: number) {
		if (typeof text === "string" && text) this.toolProse.push({ text, visibleThrough: [[at, text.length]] });
	}

	observe(event: TurnWireEvent, at = Date.now()) {
		// SessionModel appends the batch at turn_end. Individual tool results
		// can arrive much earlier if a sibling tool is still working.
		if (event.type === "turn_end") {
			const message = event.message;
			if (message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") return;
			// Match the transcript's authored order even if tools finished
			// out of order. A solution is visible only after a clean verdict.
			const results = new Map(event.toolResults.map(result => [result.toolCallId, result]));
			for (const block of message.content) {
				if (block.type !== "toolCall" || block.argumentsError) continue;
				const result = results.get(block.id);
				if (!result || result.isError !== false || result.toolName !== block.name) continue;
				this.delivered.set(block.id, at);
				if (block.name === "problem") {
					this.solution = block.arguments.modelSolution;
					this.show(block.arguments.statement, at);
				} else if (block.name === "conclude") {
					if (block.arguments.outcome !== "dismissed") {
						this.show(block.arguments.verdict, at);
						this.show(this.solution ?? block.arguments.solutionReveal, at);
					}
					this.solution = undefined;
				} else {
					this.show(sendToUserText(block) ?? displayedReference(result)?.text, at);
				}
			}
			return;
		}
		if (event.type !== "message_update" && event.type !== "message_end" && event.type !== "message_start") return;
		const m = event.message;
		if (m.role !== "assistant") return;
		if (!this.current || event.type === "message_start") {
			this.current = { timestamp: m.timestamp, parts: new Map(), at };
			this.frames.push(this.current);
		}
		const frame = this.current;
		frame.timestamp = m.timestamp;
		frame.at = at;
		for (const [index, block] of m.content.entries()) {
			const text = block.type === "text" ? block.text : undefined;
			if (!text) continue;
			const old = frame.parts.get(index);
			if (old?.text === text) continue;
			const visibleThrough = old && text.startsWith(old.text) ? old.visibleThrough : [];
			if (visibleThrough.at(-1)?.[0] === at) visibleThrough.pop();
			visibleThrough.push([at, text.length]);
			frame.parts.set(index, { text, visibleThrough });
		}
		if (event.type === "message_end") this.current = undefined;
	}

	live() { return this.frames.flatMap(frame => [...frame.parts.values()]).concat(this.toolProse); }

	stamp(messages: AgentMessage[], base: number) {
		let cursor = 0;
		return messages.map((m, index) => {
			if (index < base) return m;
			if (m.role === "toolResult") {
				const at = this.delivered.get(m.toolCallId);
				return at === undefined ? m : { ...m, goalVisibility: { at, parts: {} } } as LhMessage;
			}
			if (m.role !== "assistant") return m;
			const frame = this.frames.find((f, i) => i >= cursor && f.timestamp === m.timestamp);
			if (!frame) return m;
			cursor = this.frames.indexOf(frame) + 1;
			const parts = Object.fromEntries([...frame.parts].map(([i, value]) => [i, value.visibleThrough]));
			return { ...m, goalVisibility: { at: frame.at, parts } } as LhMessage;
		});
	}
}
