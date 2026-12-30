import { isCourseHistory, isSpokenLanguage } from "@/src/core";
import { chooseSessionLanguage, getChat, keepSessionLanguage, sessionLanguage } from "@/src/server";

/** The language dictated in one session (src/server/session-language.ts). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const chat = getChat((await params).id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	return Response.json({ language: sessionLanguage(chat) }, { headers: { "Cache-Control": "no-store" } });
}

/** `recording` settles the language a session starts with. Without it, this is the learner's pick. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const chat = getChat((await params).id);
	if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
	if (isCourseHistory(chat.course)) return Response.json({ error: "Course history is read-only." }, { status: 409 });
	const body = await req.json().catch(() => null) as { language?: unknown; recording?: unknown } | null;
	if (!isSpokenLanguage(body?.language)) return Response.json({ error: "Choose German or English." }, { status: 400 });
	if (body.recording === true) keepSessionLanguage(chat.id, body.language);
	else chooseSessionLanguage(chat.id, body.language);
	return Response.json({ language: body.language });
}
