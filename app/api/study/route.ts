import { nextUpJson, readBoundedJson, sessionReport, startNext, todayHistoryJson } from "@/src/server";

export async function GET(req: Request) {
	const params = new URL(req.url).searchParams;
	const session = params.get("session");
	if (session !== null) return sessionReport(session, undefined, params.get("view"));
	const json = await (params.get("view") === "next" ? nextUpJson() : todayHistoryJson());
	return new Response(json, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export async function PUT(req: Request) {
	const edit = await readBoundedJson(req, 2048).catch(() => null);
	if (!edit || typeof edit !== "object" || !("id" in edit))
		return Response.json({ error: "Invalid session update." }, { status: 400 });
	return sessionReport(edit.id, edit);
}

export async function POST(req: Request) {
	const step = await readBoundedJson(req, 40_000).catch(() => null);
	if (!step || typeof step !== "object") return Response.json({ error: "Invalid step." }, { status: 400 });
	const result = await startNext(step as Record<string, unknown>);
	return Response.json(result, { status: "error" in result ? result.status : 200 });
}
