import { NextRequest } from "next/server";
import { agentStream } from "./handler";

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return agentStream(req, (await params).slug);
}
