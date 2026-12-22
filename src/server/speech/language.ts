import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { transformMathDelimiters } from "../../core/math-delims.ts";
import type { FormulaReference } from "./math.ts";

// Load the language data only for read-aloud. A short or ambiguous fragment
// should never force a particular language or evict an existing recording.
export async function speechLanguage(text: string): Promise<string | undefined> {
	const { eld } = await import("eld/large");
	const result = eld.detect(text);
	return result.isReliable() ? result.language || undefined : undefined;
}

export async function translated(language: string | undefined, script: string): Promise<boolean> {
	if (!language) return false;
	const spoken = await speechLanguage(script);
	return !!spoken && spoken !== language;
}

type Node = { type: string; value?: string; alt?: string; children?: Node[] };

/** Read the learner-visible words directly, avoiding a rewrite for ordinary
 * prose. Keep links' labels, omit their URLs, and exclude code and formulas
 * from language detection. The same text is a fallback for a bad rewrite. */
export function speechSource(markdown: string) {
	const tree = fromMarkdown(transformMathDelimiters(markdown), {
		extensions: [math(), gfm()],
		mdastExtensions: [mathFromMarkdown(), gfmFromMarkdown()],
	}) as Node;
	let needsScript = false;
	function read(node: Node, references?: readonly FormulaReference[]): string {
		switch (node.type) {
			case "math":
			case "inlineMath": {
				needsScript = true;
				const tex = node.value?.trim();
				if (!references) return " ";
				return references.find(ref => ref.tex === tex)?.reading || tex || "";
			}
			case "code":
				needsScript = true;
				return "";
			case "inlineCode": return references ? node.value ?? "" : " ";
			case "text": return node.value ?? "";
			case "image":
			case "imageReference": return node.alt ?? "";
			case "break": return "\n";
			case "table": needsScript = true; break;
		}
		const separator = node.type === "tableRow" ? ", "
			: ["root", "list", "listItem", "blockquote", "table"].includes(node.type) ? "\n\n" : "";
		return (node.children ?? []).map(child => read(child, references)).filter(Boolean).join(separator);
	}
	const prose = read(tree);
	return { prose, needsScript, render: (refs: readonly FormulaReference[]) => read(tree, refs).trim() };
}

/** Keep saved delivery preferences intact, including old factory presets
 * that started with a fixed "Sprache" or "Language" field. */
export function deliveryInstructions(style: string, language?: string): string {
	const delivery = style.replace(/^\s*(?:Sprache|Language)\s*:\s*[^.\n]*(?:\.|$)/gim, "").trim();
	return [
		delivery,
		language ? `The source language is ${new Intl.DisplayNames(["en"], { type: "language" }).of(language)}.` : "",
		"Read the input exactly as written. Keep the original language and pronunciation of each passage, including language switches. Never translate. This overrides any language preference in the delivery style.",
	].filter(Boolean).join("\n");
}
