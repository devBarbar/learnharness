import { usageReport } from "@/src/server";

export async function GET(request: Request) {
	return Response.json(await usageReport(request.signal), { headers: { "Cache-Control": "private, no-store" } });
}
