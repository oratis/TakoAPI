import { NextResponse } from "next/server";
import { NO_STORE_HEADERS } from "@/lib/http";

export function privateJson<T>(value: T, status = 200) {
  return NextResponse.json(value, { status, headers: NO_STORE_HEADERS });
}

// Mutations made with session cookies must come from this deployment. Do
// not trust a client-supplied Forwarded / X-Forwarded-Host header.
export function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  if (
    !origin ||
    (fetchSite && fetchSite !== "same-origin") ||
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  )
    return false;
  try {
    return origin === new URL(process.env.AUTH_URL || process.env.NEXTAUTH_URL || req.url).origin;
  } catch {
    return false;
  }
}
