import { researchPaper } from "@/src/server";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; paperId: string }> }) {
	const { id, paperId } = await params;
	return researchPaper(id, paperId, new URL(request.url).searchParams);
}
