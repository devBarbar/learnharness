import { companionNameChapter } from "@/src/server";

export async function PUT(req: Request) {
	return companionNameChapter(req);
}
