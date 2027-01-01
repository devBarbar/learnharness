import { build } from "esbuild";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const outdir = "ios/Renderer";
await mkdir(outdir + "/fonts", { recursive: true });
// Keep this build’s release notes available when the paired host is offline or still on an older release.
await copyFile("changelog.json", outdir + "/changelog.json");
await build({
	entryPoints: ["ios/web/prose.mjs", "ios/web/plan.jsx"], outdir, bundle: true,
	target: "safari17", minify: true, jsx: "automatic", legalComments: "linked",
});
const katex = "node_modules/katex/";
await copyFile(katex + "LICENSE", outdir + "/KaTeX-LICENSE.txt");
await copyFile(katex + "dist/katex.min.css", outdir + "/katex.min.css");
for (const font of await readdir(katex + "dist/fonts")) {
	if (font.endsWith(".woff2")) await copyFile(katex + "dist/fonts/" + font, outdir + "/fonts/" + font);
}
for (const page of ["prose", "plan"]) {
	const css = await readFile("ios/web/" + page + ".css", "utf8");
	await writeFile(outdir + "/" + page + ".css", css + (page === "plan" ? await readFile("components/plan-readiness.css", "utf8") : ""));
	await writeFile(outdir + "/" + page + ".html", `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src data:; base-uri 'none'${page === "prose" ? "; frame-src lh-demo:" : ""}">
${page === "prose" ? '<link rel="stylesheet" href="katex.min.css">' : ""}
<link rel="stylesheet" href="${page}.css">
<main></main>
<script src="${page}.js"></script>`);
}
