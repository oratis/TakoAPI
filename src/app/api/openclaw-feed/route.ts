import { openClawFeed } from "@/lib/openclaw-feed";
import { PUBLIC_CACHE_HEADERS } from "@/lib/http";

export async function GET() {
  return new Response(await openClawFeed(24), {
    headers: {
      ...PUBLIC_CACHE_HEADERS,
      "Content-Type": "text/markdown; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
