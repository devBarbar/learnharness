import { folderSources, readBoundedJson } from "@/src/server";

export async function POST(request: Request) {
	try {
		const body = await readBoundedJson(request, 512 * 1024);
		if (body && typeof body === "object") return folderSources(body as Record<string, unknown>);
	} catch { /* Invalid or oversized request. */ }
	return Response.json({ error: "Could not read the source selection." }, { status: 400 });
}
