import { changeGoals, readGoals } from "@/src/server";

export function GET() { return readGoals(); }
export async function POST(req: Request) {
	if (!req.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
	return changeGoals(await req.json().catch(() => null));
}
