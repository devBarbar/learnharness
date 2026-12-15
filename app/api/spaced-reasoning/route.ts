import { reasoningLibrary, startReasoning } from "@/src/server";

export async function GET() {
	return Response.json(reasoningLibrary().status, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
	const body = await request.json().catch(() => null);
	const result = await startReasoning(body?.token, undefined, body?.defer === true);
	return Response.json(result, { status: result.status ?? 200 });
}
