import test from "node:test";
import assert from "node:assert/strict";
import { markdown } from "../ios/web/markdown.mjs";
import { mobileMath } from "../src/server/companion/mobile-session.ts";

test("a legacy multiline matrix ends before the next callout without changing literal code", () => {
	const matrix = "H = \\begin{pmatrix} 1&0 \\\\ 0&1 \\end{pmatrix}\n\\quad\\begin{matrix} a \\\\ b \\end{matrix}";
	const legacy = "$$" + matrix + "$$";
	const source = legacy + "\n\n> [!IMPORTANT]\n> Use $H$.";
	const html = markdown(mobileMath(source));
	assert.match(html, /katex-display/);
	assert.match(html, /<aside><p>Use /);
	assert.doesNotMatch(html, /katex-error|!IMPORTANT/);
	const framed = "$$\n" + matrix + "\n$$";
	assert.equal(mobileMath(legacy), framed);
	for (const text of [framed, "~~~\n" + legacy + "\n~~~", "$$x^2$$", "$$\\unknown\nx$$", "$$x\n\ny$$"]) {
		assert.equal(mobileMath(text), text);
	}
});

test("the bits lesson has a real table, list, underbrace and key idea", () => {
	const html = markdown([
		"## Why each bit doubles the count", "",
		"| Bits | Patterns | Count |", "|---|---|---|", "| 2 | `00` `01` `10` `11` | 4 |", "",
		"- First copy", "- Second copy", "",
		"After $n-1$ steps: $\\underbrace{2 \\cdot 2 \\cdots 2}_{n} = 2^n$.", "",
		"> [!IMPORTANT]", "> $n$ bits give **exactly** $2^n$ patterns.",
	].join("\n"));
	assert.match(html, /<h2>Why each bit doubles the count<\/h2>/);
	assert.match(html, /<table><thead><tr><th>Bits<\/th><th>Patterns/);
	assert.match(html, /<td><code>00<\/code>/);
	assert.match(html, /<ul><li>/);
	assert.match(html, /<aside>.*<strong>exactly<\/strong>/s);
	assert.equal(html.match(/class="katex"/g)?.length, 4);
	assert.match(html, /munder/);
	assert.doesNotMatch(html, /IMPORTANT|katex-error|\|---/);
});

test("math delimiters, fenced code and standalone callout markers", () => {
	const html = markdown("> [!TIP]\n>\n> Try \\(x^2\\)\n\n$$\nx^2\n$$\n\n~~~\n$x$\n~~~");
	assert.match(html, /<aside><p>Try /);
	assert.match(html, /class="katex-display"/);
	assert.match(html, /<pre><code>\$x\$<\/code><\/pre>/);
	assert.doesNotMatch(html, /!TIP/);
});

test("tutor and user text cannot load remote resources or run scripts", () => {
	const html = markdown('<script>alert(1)</script>\n\n![photo](https://example.com/image) [click](javascript:alert)\n\n$\\href{https://example.com}{x}$');
	assert.doesNotMatch(html, /<(?:script|img|a)\b|\shref=/i);
	assert.match(html, /&lt;script&gt;/);
});

test("only local versioned research citations can open the iPhone passage reader", () => {
	const url = "/api/research/course_a-b/papers/" + "a".repeat(64) + "?v=1&page=2";
	assert.match(markdown("[Study](" + url + ")"), /href="lh-paper:\/api\/research\/course_a-b\/papers\/a{64}\?v=1&amp;page=2"/);
	assert.doesNotMatch(markdown("[Remote](https://example.com" + url + ") [Draft](" + url + "&draft=2)"), /href=/);
});

test("a Mermaid diagram is drawn, and one that can't be drawn stays readable", () => {
	const html = markdown('```mermaid\nflowchart LR\n  A["<b>Question</b>"] --> B["Answer"]\n  click A "https://example.com"\n```');
	assert.match(html, /^<div class="diagram" style="max-width:[\d.]+em"><svg/);
	assert.match(html, /Answer/);
	assert.doesNotMatch(html, /<pre>|href=|<script|<img/);
	assert.match(markdown("```mermaid\nnot a diagram <script>\n```"), /<pre><code>not a diagram &lt;script&gt;<\/code><\/pre>/);
});
