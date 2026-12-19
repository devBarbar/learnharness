import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Paper, Passage } from "../core/contracts/research-course.ts";

const digest = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
type Details = Omit<Paper, "id" | "checksum">;

function artifactId(paper: Details, checksum: string, text: string) {
	return digest(JSON.stringify([paper.doi, paper.title, paper.year, paper.format, checksum, digest(text)]));
}

export function savePaper(directory: string, details: Details, bytes: Uint8Array, passages: Passage[]): Paper {
	const checksum = digest(bytes);
	const text = JSON.stringify(passages);
	const id = artifactId(details, checksum, text);
	const paper = { ...details, id, checksum };
	if (!passages.some(p => p.page === paper.page && paper.quote.trim() && p.text.replace(/\s+/g, " ").includes(paper.quote.replace(/\s+/g, " ")))) {
		throw new Error("Missing supporting passage");
	}
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const target = join(/* turbopackIgnore: true */ directory, id);
	if (existsSync(target)) {
		readPassages(directory, paper);
		return paper;
	}
	const stage = mkdtempSync(join(/* turbopackIgnore: true */ directory, ".stage-"));
	try {
		writeFileSync(join(stage, "original." + details.format), bytes, { mode: 0o600 });
		writeFileSync(join(stage, "passages.json"), text, { mode: 0o600 });
		renameSync(stage, target);
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
	return paper;
}

function readArtifact(directory: string, paper: Paper) {
	if (!/^[a-f0-9]{64}$/.test(paper.id) || !["pdf", "html", "xml"].includes(paper.format)) throw new Error("Invalid paper");
	const folder = join(/* turbopackIgnore: true */ directory, paper.id);
	const original = join(folder, "original." + paper.format);
	const index = join(folder, "passages.json");
	if (!lstatSync(folder).isDirectory() || !lstatSync(original).isFile() || !lstatSync(index).isFile()) {
		throw new Error("Invalid paper files");
	}
	const bytes = readFileSync(original);
	const text = readFileSync(index, "utf8");
	if (digest(bytes) !== paper.checksum || artifactId(paper, paper.checksum, text) !== paper.id) {
		throw new Error("Saved paper or passages have changed");
	}
	return { bytes, text };
}

export function readPassages(directory: string, paper: Paper): Passage[] {
	return JSON.parse(readArtifact(directory, paper).text);
}

export function readOriginal(directory: string, paper: Paper): Uint8Array {
	return readArtifact(directory, paper).bytes;
}
