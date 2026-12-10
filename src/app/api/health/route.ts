import { NextResponse } from "next/server";
import { getGeminiProvider } from "@/lib/ai/gemini";
import { ensureDemoUsersSeeded, getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const checkAi = url.searchParams.get("checkAi") === "true";

  const storage = getStorage();
  await ensureDemoUsersSeeded(storage);
  const gemini = getGeminiProvider();

  const [reports, matches, events] = await Promise.all([
    storage.listReports(),
    storage.listAllMatches(),
    storage.listAgentEvents(200),
  ]);

  const geminiHealth = checkAi
    ? await gemini.verifyModelHealth(false)
    : {
        configured: gemini.isConfigured(),
        generationReady: gemini.isConfigured(),
        status: gemini.isConfigured() ? ("connected" as const) : ("unconfigured" as const),
        primaryModel: process.env.GEMINI_MODEL || "gemini-3.8-flash",
        fallbackModel: process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite",
        checkedAt: new Date().toISOString(),
        message: gemini.isConfigured()
          ? "Gemini API credentials configured."
          : "GEMINI_API_KEY not configured; deterministic matching active.",
      };

  const recoveredCount = reports.filter((r) => r.status === "recovered").length;

  return NextResponse.json({
    ok: true,
    service: "findback-ai",
    timestamp: new Date().toISOString(),
    storage: storage.getDiagnostics(),
    gemini: geminiHealth,
    metrics: {
      totalReports: reports.length,
      lostReports: reports.filter((r) => r.type === "lost").length,
      foundReports: reports.filter((r) => r.type === "found").length,
      potentialMatches: matches.length,
      recoveredItems: Math.floor(recoveredCount / 2) || recoveredCount,
      agentEventsRecorded: events.length,
    },
  });
}
