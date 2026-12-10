import { NextResponse } from "next/server";
import { getGeminiProvider } from "@/lib/ai/gemini";
import { getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const limitParam = Number.parseInt(url.searchParams.get("limit") || "60", 10);
  const limit = Number.isFinite(limitParam)
    ? Math.min(120, Math.max(1, limitParam))
    : 60;

  const storage = getStorage();
  const gemini = getGeminiProvider();

  const [events, geminiHealth] = await Promise.all([
    storage.listAgentEvents(limit),
    gemini.verifyModelHealth(false),
  ]);

  return NextResponse.json({
    events,
    gemini: geminiHealth,
    storage: storage.getDiagnostics(),
  });
}
