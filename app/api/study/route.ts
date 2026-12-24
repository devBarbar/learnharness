import { readBoundedJson, sessionReport, todayHistory } from "@/src/server";

export async function GET(req: Request) {
	const params = new URL(req.url).searchParams;
	const session = params.get("session");
	if (session !== null) return sessionReport(session, undefined, params.get("view"));
	return Response.json(await todayHistory(), { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req: Request) {
	const edit = await readBoundedJson(req, 2048).catch(() => null);
	if (!edit || typeof edit !== "object" || !("id" in edit))
		return Response.json({ error: "Invalid session update." }, { status: 400 });
	return sessionReport(edit.id, edit);
}
