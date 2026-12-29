/**
 * THE SESSION MARKDOWN EXPORT (owner, release polish 2026-10-06): the
 * User-facing, anchorless session export, with recorded learner thinking,
 * selected and correct options, confidence, revealed answers and timestamps
 * in the server process's local time zone (the user's machine in desktop
 * mode), to seconds with the numeric UTC offset. No model reasoning.
 *
 * GET /api/chats/:id/markdown → the main session as one markdown file
 * (Content-Disposition attachment; filename from the slugified title).
 * 404 unknown chat. Both teach and practice use the shared rendering
 * engine; only this route opts into the learner record projection.
 */
import { sessionMarkdown } from "@/src/core";
import { getChat, getChatFileKey, globalCache } from "@/src/server";

/** Filename-safe title (own module scope on purpose: tiny + pure). `ascii`
 *  keeps a-z0-9 only (the plain `filename` fallback); otherwise letters,
 *  marks and digits in any script survive (`filename*`). Capped at 60
 *  characters so the name stays under the common 255-byte limit. */
function slugify(title: string, ascii = true): string {
	const slug = Array.from(
		title
			.toLowerCase()
			.normalize(ascii ? "NFKD" : "NFC")
			.replace(ascii ? /[^a-z0-9]+/g : /[^\p{L}\p{N}\p{M}]+/gu, "-")
			.replace(/^-+|-+$/g, ""),
	)
		.slice(0, 60)
		.join("")
		.replace(/-+$/, "");
	return slug.length > 0 ? slug : "session";
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const record = getChat(id);
	if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
	const fileKey = getChatFileKey(id);
	const cache = globalCache<Map<string, { key: string; markdown: string }>>("chat-markdown", () => new Map());
	const hit = fileKey !== null ? cache.get(id) : undefined;
	let markdown: string;
	if (hit && hit.key === fileKey) {
		markdown = hit.markdown;
	} else {
		markdown = sessionMarkdown(record.messages, { title: record.title, anchors: false, learnerRecord: true, createdAt: record.createdAt });
		if (fileKey !== null) {
			if (cache.size > 64) cache.clear();
			cache.set(id, { key: fileKey, markdown });
		}
	}
	return new Response(markdown, {
		headers: {
			"content-type": "text/markdown; charset=utf-8",
			"content-disposition": `attachment; filename="${slugify(record.title)}.md"; filename*=UTF-8''${encodeURIComponent(slugify(record.title, false))}.md`,
		},
	});
}
