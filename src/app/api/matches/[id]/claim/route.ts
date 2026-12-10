import { NextResponse } from "next/server";
import { orchestrateInitiateClaim } from "@/lib/agents/coordinator";
import { handleApiError, requireMutatingAuth } from "@/lib/api-helpers";
import { sanitizeClaimForViewer } from "@/lib/sanitize";

export const maxDuration = 30;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireMutatingAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const { claim } = await orchestrateInitiateClaim({
      matchId: id,
      claimantId: auth.user.id,
      claimantDemoWorkspaceId: auth.user.demoWorkspaceId,
      storage: auth.storage,
    });
    return NextResponse.json(
      { claim: sanitizeClaimForViewer(claim, auth.user.id) },
      { status: 201 }
    );
  } catch (err) {
    return handleApiError(err, "Unable to initiate ownership verification.");
  }
}
