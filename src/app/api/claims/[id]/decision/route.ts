import { NextResponse } from "next/server";
import { orchestrateClaimDecision } from "@/lib/agents/coordinator";
import {
  handleApiError,
  parseJsonBody,
  requireMutatingAuth,
} from "@/lib/api-helpers";
import { sanitizeClaimForViewer } from "@/lib/sanitize";
import { claimDecisionSchema } from "@/lib/validation";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireMutatingAuth(req);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(
    req,
    claimDecisionSchema,
    "Invalid claim decision."
  );
  if (!parsed.ok) return parsed.response;

  const { id } = await context.params;
  try {
    const { claim } = await orchestrateClaimDecision({
      claimId: id,
      actorId: auth.user.id,
      actorDemoWorkspaceId: auth.user.demoWorkspaceId,
      action: parsed.data.action,
      decisionNote: parsed.data.decisionNote,
      storage: auth.storage,
    });
    return NextResponse.json({
      claim: sanitizeClaimForViewer(claim, auth.user.id),
    });
  } catch (err) {
    return handleApiError(err, "Unable to update claim status.");
  }
}
