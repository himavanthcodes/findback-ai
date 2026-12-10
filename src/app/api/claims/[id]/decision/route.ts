import { NextResponse } from "next/server";
import {
  orchestrateClaimDecision,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sanitizeClaimForViewer } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";
import { claimDecisionSchema } from "@/lib/validation";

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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = claimDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid claim decision." },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  try {
    const { claim } = await orchestrateClaimDecision({
      claimId: id,
      actorId: user.id,
      actorDemoWorkspaceId: user.demoWorkspaceId,
      action: parsed.data.action,
      decisionNote: parsed.data.decisionNote,
      storage,
    });
    return NextResponse.json({ claim: sanitizeClaimForViewer(claim, user.id) });
  } catch (err) {
    if (err instanceof WorkflowError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Unable to update claim status." },
      { status: 500 }
    );
  }
}
