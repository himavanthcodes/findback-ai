import { NextResponse } from "next/server";
import {
  orchestrateSubmitVerificationAnswers,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sanitizeClaimForViewer } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";
import { submitVerificationAnswersSchema } from "@/lib/validation";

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

  const rate = checkRateLimit(`claims:verify:${user.id}`, 10, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Verification attempt rate limit exceeded. Wait ${rate.retryAfterSeconds}s.`,
      },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = submitVerificationAnswersSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid answers." },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  try {
    const { claim } = await orchestrateSubmitVerificationAnswers({
      claimId: id,
      claimantId: user.id,
      actorDemoWorkspaceId: user.demoWorkspaceId,
      answers: parsed.data.answers,
      storage,
    });
    return NextResponse.json({
      claim: sanitizeClaimForViewer(claim, user.id),
    });
  } catch (err) {
    if (err instanceof WorkflowError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Unable to evaluate verification answers." },
      { status: 500 }
    );
  }
}
