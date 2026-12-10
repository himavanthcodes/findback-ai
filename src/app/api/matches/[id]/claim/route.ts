import { NextResponse } from "next/server";
import {
  orchestrateInitiateClaim,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { getStorage } from "@/lib/storage";

export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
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
      storage,
    });
    return NextResponse.json({ claim }, { status: 201 });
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
