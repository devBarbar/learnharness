import katex from "katex";
import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { repairMathForDisplay, transformMathDelimiters } from "../../src/core/math-delims.ts";
import { MERMAID_FONT_SIZE, renderMermaid } from "../../components/mermaid-render.ts";

const options = { extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()] };
const alert = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;
const escape = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const children = node => node.children.map(render).join("");
const tags = { paragraph: "p", strong: "strong", emphasis: "em", delete: "del", listItem: "li" };

let diagrams = 0;
// Drawn by the desktop's renderer. Text it can't draw stays readable as code.
function diagram(source) {
	const font = typeof document === "undefined" ? undefined : getComputedStyle(document.body).fontFamily;
	const { svg } = renderMermaid(source, font, "diagram-" + ++diagrams);
	if (!svg) return;
	const width = Number(/<svg\b[^>]*?\swidth="([\d.]+)/.exec(svg)?.[1]);
	return '<div class="diagram"' + (width ? ' style="max-width:' + width / MERMAID_FONT_SIZE + 'em"' : "") + ">" + svg + "</div>";
}

// Only emit our own tags, diagrams and KaTeX output. Never load lesson-provided HTML or remote media.
function render(node) {
	const tag = tags[node.type];
	if (tag) return "<" + tag + ">" + children(node) + "</" + tag + ">";
	switch (node.type) {
		case "heading": return "<h" + node.depth + ">" + children(node) + "</h" + node.depth + ">";
		case "break": return "<br>";
		case "thematicBreak": return "<hr>";
		case "inlineCode": return "<code>" + escape(node.value) + "</code>";
		case "code": return node.lang?.toLowerCase() === "mermaid" && diagram(node.value) || "<pre><code>" + escape(node.value) + "</code></pre>";
		case "image": case "imageReference": return escape(node.alt ?? "");
		case "list": return node.ordered ? '<ol start="' + node.start + '">' + children(node) + "</ol>" : "<ul>" + children(node) + "</ul>";
		case "blockquote": {
			const first = node.children[0];
			const marker = first?.type === "paragraph" && first.children[0];
			if (marker?.type !== "text" || !alert.test(marker.value)) return "<blockquote>" + children(node) + "</blockquote>";
			marker.value = marker.value.replace(alert, "");
			if (!marker.value) {
				first.children.shift();
				if (first.children[0]?.type === "break") first.children.shift();
				if (!first.children.length) node.children.shift();
			}
			return '<aside>' + children(node) + "</aside>";
		}
		case "table": {
			const rows = node.children.map((row, i) => {
				const cell = i ? "td" : "th";
				return "<tr>" + node.align.map((_, j) =>
					"<" + cell + ">" + (row.children[j] ? children(row.children[j]) : "") + "</" + cell + ">"
				).join("") + "</tr>";
			});
			return '<div class="scroll"><table><thead>' + rows.shift() + "</thead><tbody>" + rows.join("") + "</tbody></table></div>";
		}
		case "math": case "inlineMath": {
			const displayMode = node.type === "math";
			const formula = katex.renderToString(node.value, { displayMode, trust: false, throwOnError: false, maxSize: 20 });
			return displayMode ? '<div class="scroll">' + formula + "</div>" : '<span class="formula">' + formula + "</span>";
		}
		case "link":
			if (/^\/api\/research\/course_[a-f0-9-]+\/papers\/[a-f0-9]{64}\?v=\d+&page=\d+$/.test(node.url))
				return '<a href="lh-paper:' + escape(node.url) + '">' + children(node) + '</a>';
			return children(node);
		case "definition": return "";
		default: return node.children ? children(node) : escape(node.value ?? "");
	}
}

export function markdown(text) {
	try {
		return children(fromMarkdown(transformMathDelimiters(repairMathForDisplay(text)), options));
	} catch {
		return "<pre>" + escape(text) + "</pre>";
	}
}
