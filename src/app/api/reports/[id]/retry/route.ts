import { NextResponse } from "next/server";
import {
  orchestrateRetryAnalysis,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sanitizeReportForViewer } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";

export const maxDuration = 30;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) return csrfErr;

  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const rate = checkRateLimit(`reports:retry:${user.id}`, 8, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Please wait before retrying AI analysis again." },
      { status: 429 }
    );
  }

  const { id } = await context.params;
  try {
    const result = await orchestrateRetryAnalysis({
      reportId: id,
      actorId: user.id,
      actorDemoWorkspaceId: user.demoWorkspaceId,
      storage,
    });
    return NextResponse.json({
      report: sanitizeReportForViewer(result.report, { viewerId: user.id }),
      matchesFound: result.matches.length,
      updatedMatches: result.updatedMatches.length,
      events: result.events,
    });
  } catch (err) {
    if (err instanceof WorkflowError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Unable to retry AI analysis." },
      { status: 500 }
    );
  }
}
