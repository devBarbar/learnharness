import { changeLearning, readBoundedJson } from "@/src/server";

export async function POST(req: Request) {
	if (!req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
	return changeLearning(await readBoundedJson(req, 4096).catch(() => null));
}
