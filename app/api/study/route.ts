import { todayHistory } from "@/src/server";

export async function GET() {
	return Response.json(await todayHistory(), { headers: { "Cache-Control": "no-store" } });
}
