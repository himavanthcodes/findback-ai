import { NextResponse } from "next/server";
import { getGeminiProvider } from "@/lib/ai/gemini";
import { checkServerlessRateLimit } from "@/lib/auth/rate-limit";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { getStorage, PersistenceConfigurationError } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const probe = url.searchParams.get("probe");
  const includeStats = url.searchParams.get("includeStats") === "true";
  const checkAi = url.searchParams.get("checkAi") === "true";

  // 1. Lightweight liveness probe — zero DB reads, zero demo seeding, zero AI calls
  if (probe === "live") {
    return NextResponse.json({
      ok: true,
      service: "findback-ai",
      probe: "live",
      timestamp: new Date().toISOString(),
    });
  }

  try {
    const storage = getStorage();
    const gemini = getGeminiProvider();

    // 2. Authenticated AI live generation diagnostic probe
    if (checkAi) {
      const user = await getAuthenticatedUser(storage);
      if (!user) {
        return NextResponse.json(
          {
            ok: false,
            error: "Authentication required to run live AI diagnostics.",
          },
          { status: 401 }
        );
      }

      const ip = req.headers.get("x-forwarded-for") || "local";
      const rate = await checkServerlessRateLimit(
        storage,
        `health:checkAi:${user.id}:${ip}`,
        5,
        60_000
      );
      if (!rate.allowed) {
        return NextResponse.json(
          {
            ok: false,
            error: `Live AI health check rate limit reached. Retry in ${rate.retryAfterSeconds}s.`,
          },
          { status: 429 }
        );
      }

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

      const geminiHealth = await gemini.verifyModelHealth(false);
      return NextResponse.json({
        ok: true,
        service: "findback-ai",
        timestamp: new Date().toISOString(),
        storage: {
          ...storage.getDiagnostics(),
          connected: true,
        },
        gemini: geminiHealth,
      });
    }

    // 3. Database readiness probe (no demo seeding, no live AI probe)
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

    // Never report generationReady=true simply because API key exists; passive summary reflects unverified/cached state only
    const geminiHealth = gemini.getPassiveHealthStatus();

    // 4. Public statistics computed only when explicitly requested
    let metrics:
      | {
          totalReports: number;
          lostReports: number;
          foundReports: number;
          potentialMatches: number;
          recoveredItems: number;
          agentEventsRecorded: number;
        }
      | undefined;

    if (includeStats) {
      const [reports, matches, events] = await Promise.all([
        storage.listReports({ includeArchived: false, limit: 200 }),
        storage.listAllMatches(),
        storage.listAgentEvents(150),
      ]);
      const publicReports = reports.filter((r) => !r.isDemo && !r.isArchived);
      const publicMatches = matches.filter((m) => !m.isDemo && m.status !== "dismissed");
      const recoveredPairs = publicMatches.filter((m) => m.status === "recovered").length;

      metrics = {
        totalReports: publicReports.length,
        lostReports: publicReports.filter((r) => r.type === "lost").length,
        foundReports: publicReports.filter((r) => r.type === "found").length,
        potentialMatches: publicMatches.length,
        recoveredItems: recoveredPairs,
        agentEventsRecorded: events.filter((e) => !e.isDemo).length,
      };
    }

    return NextResponse.json({
      ok: true,
      service: "findback-ai",
      timestamp: new Date().toISOString(),
      storage: {
        ...storage.getDiagnostics(),
        connected: true,
      },
      gemini: geminiHealth,
      ...(metrics ? { metrics } : {}),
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
