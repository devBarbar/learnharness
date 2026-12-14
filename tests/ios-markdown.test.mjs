import test from "node:test";
import assert from "node:assert/strict";
import { markdown } from "../ios/web/markdown.mjs";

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
