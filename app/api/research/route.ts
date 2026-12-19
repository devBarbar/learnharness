import { researchGet, researchPost } from "@/src/server";

export function GET(request: Request) {
	return researchGet(new URL(request.url).searchParams);
}

export async function POST(request: Request) {
	return researchPost(await request.json().catch(() => null));
}
