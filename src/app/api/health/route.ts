import { NextResponse } from "next/server";
import { getGeminiProvider } from "@/lib/ai/gemini";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import {
  ensureDemoUsersSeeded,
  getStorage,
  PersistenceConfigurationError,
} from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const checkAi = url.searchParams.get("checkAi") === "true";

  if (checkAi) {
    const ip = req.headers.get("x-forwarded-for") || "local";
    const rate = checkRateLimit(`health:checkAi:${ip}`, 6, 60_000);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: `Live AI health check rate limit reached. Retry in ${rate.retryAfterSeconds}s.`,
        },
        { status: 429 }
      );
    }
  }

  try {
    const storage = getStorage();
    const pingResult = await storage.ping();
    if (!pingResult.ok) {
      return NextResponse.json(
        {
          ok: false,
          service: "findback-ai",
          timestamp: new Date().toISOString(),
          storage: {
            ...storage.getDiagnostics(),
            connected: false,
            detail: pingResult.detail,
          },
          error: "Database connectivity check failed.",
        },
        { status: 503 }
      );
    }

    await ensureDemoUsersSeeded(storage);
    const gemini = getGeminiProvider();

    const [reports, matches, events] = await Promise.all([
      storage.listReports(),
      storage.listAllMatches(),
      storage.listAgentEvents(150),
    ]);

    const geminiHealth = checkAi
      ? await gemini.verifyModelHealth(false)
      : {
          configured: gemini.isConfigured(),
          generationReady: gemini.isConfigured(),
          status: gemini.isConfigured()
            ? ("connected" as const)
            : ("unconfigured" as const),
          primaryModel: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
          fallbackModel:
            process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash",
          checkedAt: new Date().toISOString(),
          message: gemini.isConfigured()
            ? "Gemini API credentials configured."
            : "GEMINI_API_KEY not configured; deterministic matching active.",
        };

    const nonArchivedReports = reports.filter((r) => !r.isArchived);
    const recoveredPairs = matches.filter((m) => m.status === "recovered").length;

    return NextResponse.json({
      ok: true,
      service: "findback-ai",
      timestamp: new Date().toISOString(),
      storage: {
        ...storage.getDiagnostics(),
        connected: true,
      },
      gemini: geminiHealth,
      metrics: {
        totalReports: nonArchivedReports.length,
        lostReports: nonArchivedReports.filter((r) => r.type === "lost").length,
        foundReports: nonArchivedReports.filter((r) => r.type === "found").length,
        potentialMatches: matches.length,
        recoveredItems: recoveredPairs,
        agentEventsRecorded: events.length,
      },
    });
  } catch (err) {
    if (err instanceof PersistenceConfigurationError) {
      return NextResponse.json(
        {
          ok: false,
          service: "findback-ai",
          error: err.message,
        },
        { status: 503 }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        service: "findback-ai",
        error: "Service health check failed.",
      },
      { status: 503 }
    );
  }
}
