import { NextResponse } from "next/server";
import { orchestrateSubmitVerificationAnswers } from "@/lib/agents/coordinator";
import {
  handleApiError,
  parseJsonBody,
  requireMutatingAuth,
} from "@/lib/api-helpers";
import { sanitizeClaimForViewer } from "@/lib/sanitize";
import { submitVerificationAnswersSchema } from "@/lib/validation";

export const maxDuration = 30;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireMutatingAuth(req, {
    rateLimitKeyPrefix: "claims:verify",
    maxRequests: 10,
    rateLimitMessage: "Verification attempt rate limit exceeded. Wait a moment.",
  });
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(
    req,
    submitVerificationAnswersSchema,
    "Invalid answers."
  );
  if (!parsed.ok) return parsed.response;

  const { id } = await context.params;
  try {
    const { claim } = await orchestrateSubmitVerificationAnswers({
      claimId: id,
      claimantId: auth.user.id,
      actorDemoWorkspaceId: auth.user.demoWorkspaceId,
      answers: parsed.data.answers,
      storage: auth.storage,
    });
    return NextResponse.json({
      claim: sanitizeClaimForViewer(claim, auth.user.id),
    });
  } catch (err) {
    return handleApiError(err, "Unable to evaluate verification answers.");
  }
}
