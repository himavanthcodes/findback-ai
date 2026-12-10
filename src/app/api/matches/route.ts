import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sanitizeReportForViewer } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET() {
  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required to view your AI matches." },
      { status: 401 }
    );
  }

  const matches = await storage.listMatchesForUser(user.id);
  const enriched = await Promise.all(
    matches.map(async (match) => {
      const [lostReport, foundReport, claim] = await Promise.all([
        storage.getReportById(match.lostReportId),
        storage.getReportById(match.foundReportId),
        storage.getClaimByMatchId(match.id),
      ]);

      const isApprovedClaimant = Boolean(
        claim &&
          claim.claimantId === user.id &&
          (claim.status === "approved" || claim.status === "recovered")
      );

      return {
        match,
        role: match.lostUserId === user.id ? ("owner" as const) : ("finder" as const),
        lostReport: lostReport
          ? sanitizeReportForViewer(lostReport, {
              viewerId: user.id,
              isApprovedClaimant,
            })
          : null,
        foundReport: foundReport
          ? sanitizeReportForViewer(foundReport, {
              viewerId: user.id,
              isApprovedClaimant,
            })
          : null,
        claim: claim
          ? {
              id: claim.id,
              status: claim.status,
              attemptCount: claim.attemptCount,
              maxAttempts: claim.maxAttempts,
            }
          : null,
      };
    })
  );

  return NextResponse.json({ matches: enriched });
}
