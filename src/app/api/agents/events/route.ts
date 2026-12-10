import { NextResponse } from "next/server";
import { getGeminiProvider } from "@/lib/ai/gemini";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sameDemoCohort, sanitizeAgentEventForViewer } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const limitParam = Number.parseInt(url.searchParams.get("limit") || "60", 10);
  const limit = Number.isFinite(limitParam)
    ? Math.min(120, Math.max(1, limitParam))
    : 60;

  const storage = getStorage();
  const fetchWindow = Math.min(240, limit * 4);
  const [user, rawEvents] = await Promise.all([
    getAuthenticatedUser(storage),
    storage.listAgentEvents(fetchWindow),
  ]);

  const gemini = getGeminiProvider();
  // Never trigger live Gemini generation on telemetry fetches; read passive/cached status only.
  const geminiHealth = gemini.getPassiveHealthStatus();

  const events = rawEvents
    .filter((event) => {
      if (!user) {
        return !event.isDemo;
      }
      if (user.isDemo) {
        return sameDemoCohort(
          { isDemo: true, demoWorkspaceId: user.demoWorkspaceId },
          { isDemo: event.isDemo, demoWorkspaceId: event.demoWorkspaceId }
        );
      }
      return !event.isDemo;
    })
    .slice(0, limit)
    .map((event) => sanitizeAgentEventForViewer(event, user));

  return NextResponse.json({
    authenticated: Boolean(user),
    events,
    gemini: geminiHealth,
    storage: storage.getDiagnostics(),
  });
}
