import { NextResponse } from "next/server";
import {
  orchestrateInitiateClaim,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sanitizeClaimForViewer } from "@/lib/sanitize";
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

  const { id } = await context.params;
  try {
    const { claim } = await orchestrateInitiateClaim({
      matchId: id,
      claimantId: user.id,
      claimantDemoWorkspaceId: user.demoWorkspaceId,
      storage,
    });
    return NextResponse.json(
      { claim: sanitizeClaimForViewer(claim, user.id) },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof WorkflowError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Unable to initiate ownership verification." },
      { status: 500 }
    );
  }
}
