import { NextResponse } from "next/server";
import { requireAuthenticatedUser } from "@/lib/api-helpers";
import {
  sameDemoCohort,
  sanitizeClaimForViewer,
  sanitizeMatchForViewer,
  sanitizeReportForViewer,
} from "@/lib/sanitize";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAuthenticatedUser(
    "Authentication required to view claims."
  );
  if (!auth.ok) return auth.response;

  const { user, storage } = auth;
  const rawClaims = await storage.listClaimsForUser(user.id);
  const claims = rawClaims.filter((c) =>
    sameDemoCohort(
      { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
      { isDemo: c.isDemo, demoWorkspaceId: c.demoWorkspaceId }
    )
  );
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
        claim: sanitizeClaimForViewer(claim, user.id),
        role: isFinder ? ("finder" as const) : ("claimant" as const),
        match: match
          ? sanitizeMatchForViewer(
              match,
              lostReport,
              foundReport,
              user.id,
              isApprovedClaimant
            )
          : null,
        lostReport: lostReport
          ? sanitizeReportForViewer(lostReport, {
              viewerId: user.id,
              isApprovedClaimant,
              isMatchedParticipant: true,
            })
          : null,
        foundReport: foundReport
          ? sanitizeReportForViewer(foundReport, {
              viewerId: user.id,
              isApprovedClaimant,
              isMatchedParticipant: true,
            })
          : null,
      };
    })
  );

  return NextResponse.json({ claims: enriched });
}
