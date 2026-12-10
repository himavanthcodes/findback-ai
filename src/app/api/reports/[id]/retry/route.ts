import { NextResponse } from "next/server";
import { orchestrateRetryAnalysis } from "@/lib/agents/coordinator";
import { handleApiError, requireMutatingAuth } from "@/lib/api-helpers";
import { sanitizeReportForViewer } from "@/lib/sanitize";

export const maxDuration = 30;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireMutatingAuth(req, {
    rateLimitKeyPrefix: "reports:retry",
    maxRequests: 8,
    rateLimitMessage: "Please wait before retrying AI analysis again.",
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const result = await orchestrateRetryAnalysis({
      reportId: id,
      actorId: auth.user.id,
      actorDemoWorkspaceId: auth.user.demoWorkspaceId,
      storage: auth.storage,
    });
    return NextResponse.json({
      report: sanitizeReportForViewer(result.report, {
        viewerId: auth.user.id,
      }),
      matchesFound: result.matches.length,
      updatedMatches: result.updatedMatches.length,
      events: result.events,
    });
  } catch (err) {
    return handleApiError(err, "Unable to retry AI analysis.");
  }
}
