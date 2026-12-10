import { NextResponse } from "next/server";
import { requireAuthenticatedUser } from "@/lib/api-helpers";
import {
  sameDemoCohort,
  sanitizeMatchForViewer,
  sanitizeReportForViewer,
} from "@/lib/sanitize";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAuthenticatedUser(
    "Authentication required to view your AI matches."
  );
  if (!auth.ok) return auth.response;

  const { user, storage } = auth;
  const rawMatches = await storage.listMatchesForUser(user.id);
  const matches = rawMatches.filter(
    (m) =>
      m.status !== "dismissed" &&
      sameDemoCohort(
        { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
        { isDemo: m.isDemo, demoWorkspaceId: m.demoWorkspaceId }
      )
  );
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
        match: sanitizeMatchForViewer(
          match,
          lostReport,
          foundReport,
          user.id,
          isApprovedClaimant
        ),
        role: match.lostUserId === user.id ? ("owner" as const) : ("finder" as const),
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
