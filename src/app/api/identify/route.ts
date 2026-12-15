// Curbstreets: POST { image: <base64 JPEG of one vehicle> } -> Identity (see src/lib/identify.ts).
// GET -> { ready } says whether the AI key is set. One call per vehicle, so a drive is a few hundred calls.
import { NextRequest, NextResponse } from "next/server";
import { aiReady, identify } from "@/lib/identify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// A light guard against a runaway client: at most 900 identifications an hour from one address.
const hits = new Map<string, number[]>();
function allowed(ip: string) {
  const now = Date.now(), list = (hits.get(ip) ?? []).filter((t) => now - t < 3600_000);
  if (list.length >= 900) return false;
  list.push(now); hits.set(ip, list);
  return true;
}

export async function GET() {
  return json({ ready: aiReady() });
}

export async function POST(req: NextRequest) {
  if (!aiReady()) return json({ error: "The AI key isn't set yet." }, 503);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "?";
  if (!allowed(ip)) return json({ error: "Too many cars this hour." }, 429);
  let image = "";
  try { image = String(((await req.json()) as { image?: unknown }).image ?? ""); } catch { return json({ error: "Bad request." }, 400); }
  image = image.replace(/^data:image\/jpeg;base64,/, "");
  if (image.length < 500 || image.length > 700_000 || !/^[A-Za-z0-9+/=]+$/.test(image)) return json({ error: "Send one JPEG under 500 KB." }, 400);
  try {
    return json(await identify(image));
  } catch (e) {
    return json({ error: (e as Error).message.slice(0, 200) }, 502);
  }
}
