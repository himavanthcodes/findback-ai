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
      { error: "Authentication required to view claims." },
      { status: 401 }
    );
  }

  const claims = await storage.listClaimsForUser(user.id);
  const enriched = await Promise.all(
    claims.map(async (claim) => {
      const [lostReport, foundReport, match] = await Promise.all([
        storage.getReportById(claim.lostReportId),
        storage.getReportById(claim.foundReportId),
        storage.getMatchById(claim.matchId),
      ]);

      const isFinder = claim.finderId === user.id;
      const isApprovedClaimant =
        claim.claimantId === user.id &&
        (claim.status === "approved" || claim.status === "recovered");

      return {
        claim: {
          ...claim,
          // Only reveal detailed AI evaluation summary to the finder reviewing the claim
          evaluation: isFinder
            ? claim.evaluation
            : claim.evaluation
              ? {
                  recommendation: claim.evaluation.recommendation,
                  confidenceBand: claim.evaluation.confidenceBand,
                  evaluatedBy: claim.evaluation.evaluatedBy,
                  evaluatedAt: claim.evaluation.evaluatedAt,
                }
              : null,
          handoverInstructions:
            isFinder || isApprovedClaimant ? claim.handoverInstructions : null,
        },
        role: isFinder ? ("finder" as const) : ("claimant" as const),
        match,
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
      };
    })
  );

  return NextResponse.json({ claims: enriched });
}
