import { NextRequest } from "next/server";
import { agentMessage } from "./handler";

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  return agentMessage(req, (await params).slug);
}
