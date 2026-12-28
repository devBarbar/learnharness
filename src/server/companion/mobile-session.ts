import { isCourseHistory } from "../../core/contracts/research-course.ts";
import type { ChatRecord, PlanBlockData } from "../../core/contracts/chat.ts";
import { derivedNodeStatus, derivePlanStatuses, latestTree } from "../../core/contracts/plan.ts";
import { canParseTex, readContentSpans } from "../../core/content-reader.ts";
import { isCourseNotice, repeatedCourseReply, retryDrops, unansweredInput, type ChatInput } from "../../core/input-events.ts";
import { activeProblemOf, activeProblemOccurrenceOf, pendingPluginQuestionOf, pendingQuestionOf } from "../../core/native-messages.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "../../core/pending.ts";
import { buildAnswer, unansweredQuestionText, questionDataFromCall, toClientQuestion, type QuestionAnswerData, type QuizToolInput } from "../../core/question-core.ts";
import { projectView } from "../../core/view.ts";
import { askedAt, owedQuestion, resumedQuestion } from "../../core/set-aside.ts";
import { speechKey } from "../../core/speech.ts";
import { practiceStarter, reasoningAttempt, reasoningTarget } from "../../core/spaced-reasoning.ts";
import { buildDemoSrcDoc } from "../../core/demo-bridge.ts";
import { embedLearnerImage } from "../../core/learner-image-svg.ts";
import type { DemoResult, VisualResult } from "../../core/contracts/jobs.ts";
import { svgImageSource } from "../../../lib/svg-image-source.ts";

export function revision(chat: ChatRecord) {
	return [chat.updatedAt, chat.messages.length, chat.messages.at(-1)?.id, chat.tree?.version ?? 0].join("/");
}

// Use the same projected calls as the desktop popup, never the frozen in-chat outline.
function livePlan(messages: ReturnType<typeof projectView>) {
	const tree = latestTree(messages);
	if (!tree?.nodes.length) return;
	const statuses = derivePlanStatuses(tree, messages);
	return {
		nodes: tree.nodes.map(({ id, title }) => ({ id, title, status: derivedNodeStatus(statuses, id) })),
		edges: tree.edges.map(({ from, to }) => ({ from, to })),
	};
}

function pending(chat: ChatRecord) {
	const call = pendingQuestionOf(chat.messages);
	if (!call) return;
	const question = questionDataFromCall(toolQuestionKind(call.tool), call.toolCallId, call.input as QuizToolInput);
	return { call, question };
}

// Build 3's Markdown reader treats a line-leading $$ as a flow fence when the
// formula spans lines. Some older lessons put both fences against the TeX.
// Frame only complete, parseable paragraphs outside literal code.
export function mobileMath(text: string) {
	if (!/^\$\$[^$\n]+\n/m.test(text)) return text;
	return readContentSpans(text).map(span => {
		if (span.kind !== "prose") return span.raw;
		return span.raw.replace(/^\$\$([^$\r\n]+(?:\r?\n[^$\r\n]+)+)\$\$[ \t]*\r?$/gm,
			(raw, body: string) => canParseTex(body, true) ? "$$\n" + body + "\n$$" : raw);
	}).join("");
}

type FeedbackDetail = { id: string; kind: "why" | "answer" };
type MobileItem = { role: string; text: string; feedback?: FeedbackDetail; image?: string; speechKey?: string; demo?: { id: string; html: string } };

/** A finished demo or figure. The builder's notes and the job stay on the desktop. */
function artifactItem(chat: ChatRecord, id: string, kind: string, result: unknown): MobileItem | undefined {
	if (kind === "demo") {
		const demo = result as DemoResult;
		if (!demo?.html) return;
		// Opened on its own, a page without a viewport would be laid out for a desktop screen.
		const viewport = /<meta[^>]+name\s*=\s*["']?viewport/i.test(demo.html) ? ""
			: '<meta name="viewport" content="width=device-width,initial-scale=1">';
		return { role: "demo", text: demo.title, demo: { id, html: buildDemoSrcDoc(viewport ? demo.html.replace(/<\/head>|<body\b|$/i, tag => viewport + tag) : demo.html) } };
	}
	if (kind === "visual") {
		const visual = result as VisualResult;
		if (!visual?.svg) return;
		const photo = visual.image && chat.imageSnapshots?.[visual.image.snapshotId];
		if (visual.image && !photo) return;
		const svg = photo ? embedLearnerImage(visual.svg, photo) : visual.svg;
		return { role: "figure", text: "", image: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgImageSource(svg)) };
	}
}

/** Emit only student-facing material. Raw tool inputs include unrevealed answers. */
export function mobileSession(chat: ChatRecord, tutorTexts?: Map<string, string>) {
	const readOnly = isCourseHistory(chat.course);
	const items: MobileItem[] = [];
	function add(role: string, text: unknown, feedback?: FeedbackDetail) {
		if (typeof text !== "string" || !text.trim()) return;
		const key = role === "assistant" ? speechKey(text) : undefined;
		if (key) tutorTexts?.set(key, text);
		items.push({ role, text: mobileMath(text), ...(feedback ? { feedback } : {}), ...(key ? { speechKey: key } : {}) });
	}
	const problem = activeProblemOf(chat.messages);
	const current = pending(chat);
	const messages = projectView(chat.messages);
	for (const message of messages) {
		if (message.metadata) {
			const part = message.parts.find(p => p.type === "data-subagent-artifact")?.data as { kind: string; result: unknown } | undefined;
			const item = part && artifactItem(chat, message.id, part.kind, part.result);
			if (item) items.push(item);
			continue;
		}
		for (const part of message.parts) {
			if (part.state === "output-error" || part.pluginQuestion || part.pluginProblem) continue;
			if (part.type === "text") add(message.role, part.text);
			if (part.type === "tool-show_image" && part.state === "output-available") {
				const shown = part.output as { snapshotId?: string; caption?: string } | undefined;
				const snapshot = shown?.snapshotId && chat.imageSnapshots?.[shown.snapshotId];
				if (snapshot && ["image/jpeg", "image/png"].includes(snapshot.mimeType)) {
					items.push({ role: "figure", text: mobileMath(shown?.caption ?? ""), image: "data:" + snapshot.mimeType + ";base64," + snapshot.data });
				}
			}
			if (part.type === "data-plan-block" && (!chat.course || !items.some(i => i.role === "plan")))
				add("plan", (part.data as PlanBlockData).nodes.map(n => "• " + n.title).join("\n"));
			if (part.type === "data-practice-thinking") add("user", (part.data as { text?: string }).text);
			if (part.type === "data-practice-next") add("user", "Next problem");
			if (part.type === "tool-problem" && part.toolCallId !== problem?.toolCallId) {
				add("problem", (part.input as { statement?: string })?.statement);
			}
			if (part.type === "tool-conclude" && part.state === "output-available" &&
				(part.input as { outcome?: string } | undefined)?.outcome !== "dismissed") add("solution", part.reveal);
			if (!QUESTION_TOOLS.some(tool => part.type === "tool-" + tool)) continue;
			const answer = part.output as QuestionAnswerData | undefined;
			if (!answer?.questionText) continue;
			add("question", answer.questionText);
			const kept = answer.setAside ? new Set(answer.notebook?.map(a => a.pageId)).size : 0;
			const said = answer.setAside ? ["Set aside for a check", answer.thinking, kept && `${kept} notebook ${kept === 1 ? "page" : "pages"} kept with this question`]
				: answer.dismissed ? ["Skipped"]
				: [answer.dontKnow && "I don’t know", ...(answer.answers ?? []).map(a => a.label), answer.text, answer.other, answer.thinking];
			add("user", said.filter(Boolean).join("\n\n"));
			if (!answer.dismissed) {
				if (part.scorePercent !== undefined) add("feedback", `Tutor score ${part.scorePercent}%`);
				if (answer.correct !== undefined) {
					const labels = answer.options?.filter(o => answer.correctIndices?.includes(o.index)).map(o => o.label);
					add("feedback", answer.correct ? "Correct" : labels?.length ? "Correct answer: " + labels.join(", ") : "Incorrect");
				}
				add("feedback", answer.explanation ?? answer.committed, {
					id: `${part.sourceMessageId}:${part.sourceContentIndex}`,
					kind: answer.explanation != null ? "why" : "answer",
				});
			}
		}
	}
	// Acknowledgements for failed drafts aren't teaching content. Keep one unresolved notice
	// at the end and collapse exact duplicate submissions caused by the old retry button.
	if (chat.course) {
		for (let i = items.length - 2; i >= 0; i--) {
			if (items[i]!.role !== "assistant" || !isCourseNotice(items[i]!.text)) continue;
			const before = items[i - 1], after = items[i + 1];
			const repeated = before?.role === "user" && after?.role === "user" && repeatedCourseReply(before.text, items[i]!.text, after.text);
			items.splice(repeated ? i - 1 : i, repeated ? 2 : 1);
		}
	}
	const starter = practiceStarter(chat.messages);
	// A question that comes back after a check brings its unfinished answer along.
	const resumed = current && resumedQuestion(chat.messages);
	if (readOnly && current) add("question", unansweredQuestionText(toClientQuestion(current.question)));
	const review = reasoningAttempt(chat.id, chat.messages, chat.sideChats);
	return {
		title: chat.title, revision: revision(chat), items, starter, plan: livePlan(messages),
		reasoning: review ? review.result?.outcome ?? "active" : reasoningTarget(chat.messages) ? "blocked" : undefined,
		// What the app sent lately, by its own IDs. It keeps a draft until its ID is here.
		arrived: chat.messages.flatMap(m => m.submissionId ?? []).slice(-20),
		desktopOnly: Boolean(pendingPluginQuestionOf(chat.messages) || problem?.pluginProblem),
		readOnly: readOnly || undefined,
		// The question put aside for a check. A draft for it waits on its device.
		aside: owedQuestion(chat.messages)?.toolCallId,
		// A check starts on a new notebook page unless the page was used since it was asked.
		question: !readOnly && current ? { ...toClientQuestion(current.question),
			...(!!(current.call.input as { checkpoint?: unknown }).checkpoint && { check: askedAt(chat.messages, current.call.messageId) }),
			...(resumed && { resumes: resumed.toolCallId, draft: resumed.answer.thinking }) } : undefined,
		problem: problem && !problem.pluginProblem ? { id: problem.toolCallId, statement: (problem.input as { statement: string }).statement } : undefined,
	};
}

export type MobileRequest = Record<string, unknown>;

/** Rebuild the answer from the exact saved call. Never accept a client grade or a tool request. */
export function mobileInput(chat: ChatRecord, body: MobileRequest): ChatInput | undefined {
	if (isCourseHistory(chat.course)) return;
	if (pendingPluginQuestionOf(chat.messages)) return;
	const text = typeof body.text === "string" ? body.text.trim() : "";
	if (text.length > 32_000) return;
	const current = pending(chat);
	// Work in the background saves the lesson too. An answer still fits as long
	// as the very same question is open.
	const same = (asked: string) => body.revision === revision(chat) || body.question === asked;
	const handwritten = body.handwritten === true && !text ? { handwritten: true as const } : {};
	const written = text || (handwritten.handwritten ? "Handwritten answer" : "");
	const sent = typeof body.submissionId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(body.submissionId) ? { submissionId: body.submissionId } : {};
	if (body.action === "retry") return body.revision === revision(chat) && !chat.course ? unansweredInput(chat.messages) : undefined;
	if (current) {
		const { call, question } = current;
		if (!same(question.question)) return;
		if (body.action !== "answer" || body.target !== call.toolCallId) return;
		const dontKnow = body.dontKnow === true;
		const values = Array.isArray(body.values) ? body.values : [];
		if (dontKnow && values.length) return;
		if (!dontKnow && question.mode === "text" && (!written || values.length)) return;
		if (!dontKnow && question.mode !== "text") {
			if (!values.length || new Set(values).size !== values.length || (question.mode === "single-select" && values.length !== 1)) return;
			if (!values.every(v => question.options.some(o => o.value === v))) return;
		}
		const confidence = typeof body.confidence === "number" && Number.isFinite(body.confidence) ? body.confidence : undefined;
		const answer = buildAnswer(question, {
			values, dontKnow, confidence, ...(question.mode === "text" && !dontKnow ? { text: written } : { thinking: text }),
		}, call.tool);
		const { messageId, contentIndex, toolCallId, tool } = call;
		return { type: "answer", toolCallId, answer, occurrence: { messageId, contentIndex, toolCallId, toolName: tool },
			...(question.mode === "text" && !dontKnow && handwritten), ...sent };
	}
	const problem = activeProblemOf(chat.messages);
	if (problem) {
		const occurrence = activeProblemOccurrenceOf(chat.messages);
		if (!occurrence || problem.pluginProblem || body.action !== "thinking" || body.target !== problem.toolCallId || !written ||
			!same((problem.input as { statement: string }).statement)) return;
		return { type: "thinking", problemCallId: problem.toolCallId, text: written, occurrence, ...handwritten, ...sent };
	}
	if (body.revision !== revision(chat)) return;
	if (body.action === "resume-lesson" && chat.course && !text) {
		const last = chat.messages.findLast(m => m.role !== "custom" || m.customType !== "plan-block");
		if (last?.role !== "assistant" || last.content[0]?.type !== "text" || !isCourseNotice(last.content[0].text)) return;
		try { retryDrops(chat.messages, true); } catch { return; }
		return { type: "retry" };
	}
	if (body.action === "next" && chat.kind === "practice" && chat.messages.length && !reasoningTarget(chat.messages)) return { type: "next" };
	if (body.action === "text" && text) return { type: "text", text, ...sent };
}
