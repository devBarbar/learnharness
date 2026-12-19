import { researchGet, researchPost } from "@/src/server";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
	return researchGet(new URL(request.url).searchParams, (await params).id);
}

export async function POST(request: Request, { params }: Context) {
	return researchPost(await request.json().catch(() => null), (await params).id);
}
