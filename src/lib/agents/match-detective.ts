import { areCategoriesCompatible } from "../ai/deterministic";
import type { GeminiProvider } from "../ai/gemini";
import { getAppConfig, MAX_AI_VISUAL_COMPARISONS_PER_RUN } from "../config";
import { isReportEffectivelySensitive, sameDemoCohort } from "../sanitize";
import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  ImageComparisonStatus,
  MatchRecord,
  ReportRecord,
} from "../types";
import { computeMatchScore } from "./scoring";

export interface MatchDetectiveOutput {
  createdMatches: MatchRecord[];
  updatedMatches: MatchRecord[];
  reactivatedMatches: MatchRecord[];
  dismissedMatches: MatchRecord[];
  evaluatedCandidates: number;
  event: AgentEventRecord;
}

const PROTECTED_MATCH_STATUSES = new Set([
  "verification_pending",
  "claim_review",
  "approved",
  "recovered",
  "rejected",
  "cancelled",
]);
const INELIGIBLE_REPORT_STATUSES = new Set([
  "approved",
  "recovered",
  "cancelled",
  "rejected",
]);

/**
 * Agent 2 — Match Detective Agent
 * Pre-filters and ranks compatible opposite-type candidates before invoking Gemini image comparison,
 * calculates explainable scores, dismisses stale matches below threshold, enforces demo isolation,
 * respects shared request deadline budgets, and prevents duplicate match records.
 */
export async function runMatchDetectiveAgent(params: {
  sourceReport: ReportRecord;
  storage: StorageAdapter;
  gemini: GeminiProvider;
  workflowId: string;
  recalculateExisting?: boolean;
  deadlineAt?: number;
}): Promise<MatchDetectiveOutput> {
  const start = Date.now();
  const {
    sourceReport,
    storage,
    gemini,
    workflowId,
    recalculateExisting = false,
    deadlineAt,
  } = params;
  const cfg = getAppConfig();

  const eventMeta = {
    isDemo: Boolean(sourceReport.isDemo),
    ...(sourceReport.demoWorkspaceId
      ? { demoWorkspaceId: sourceReport.demoWorkspaceId }
      : {}),
    participantIds: [sourceReport.userId],
  };

  if (
    sourceReport.isArchived ||
    INELIGIBLE_REPORT_STATUSES.has(sourceReport.status)
  ) {
    const event: AgentEventRecord = {
      id: `evt_${crypto.randomUUID()}`,
      workflowId,
      ...eventMeta,
      agentName: "MatchDetectiveAgent",
      action: "skip_ineligible_report",
      status: "skipped",
      summary: `Skipped candidate matching for "${sourceReport.itemName}" because its status (${sourceReport.status}) is closed or terminal.`,
      relatedReportId: sourceReport.id,
      durationMs: Date.now() - start,
      createdAt: new Date().toISOString(),
    };
    await storage.recordAgentEvent(event);
    return {
      createdMatches: [],
      updatedMatches: [],
      reactivatedMatches: [],
      dismissedMatches: [],
      evaluatedCandidates: 0,
      event,
    };
  }

  const oppositeType = sourceReport.type === "lost" ? "found" : "lost";
  const allCandidates = await storage.listReports({
    type: oppositeType,
    includeArchived: false,
    ...(sourceReport.isDemo && sourceReport.demoWorkspaceId
      ? { demoWorkspaceId: sourceReport.demoWorkspaceId }
      : {}),
    limit: 200,
  });

  // Filter incompatible, archived, demo-mismatched, or inactive candidates before any expensive AI request
  const compatible = allCandidates.filter((candidate) => {
    if (candidate.userId === sourceReport.userId) return false;
    if (
      !sameDemoCohort(
        {
          isDemo: sourceReport.isDemo,
          demoWorkspaceId: sourceReport.demoWorkspaceId,
        },
        {
          isDemo: candidate.isDemo,
          demoWorkspaceId: candidate.demoWorkspaceId,
        }
      )
    ) {
      return false;
    }
    if (candidate.isArchived || INELIGIBLE_REPORT_STATUSES.has(candidate.status)) {
      return false;
    }
    return areCategoriesCompatible(sourceReport.category, candidate.category);
  });

  // Prioritize strongest candidates by preliminary deterministic score
  const rankedCandidates = compatible
    .map((candidate) => {
      const lostReport = sourceReport.type === "lost" ? sourceReport : candidate;
      const foundReport =
        sourceReport.type === "found" ? sourceReport : candidate;
      const prelim = computeMatchScore({
        lostReport,
        foundReport,
        imageSimilarity: null,
      });
      return { candidate, lostReport, foundReport, prelim };
    })
    .sort((a, b) => b.prelim.overallScore - a.prelim.overallScore)
    .slice(0, 25);

  const createdMatches: MatchRecord[] = [];
  const updatedMatches: MatchRecord[] = [];
  const reactivatedMatches: MatchRecord[] = [];
  const dismissedMatches: MatchRecord[] = [];
  const processedMatchIds = new Set<string>();
  let aiVisualComparisons = 0;

  for (const { lostReport, foundReport, prelim } of rankedCandidates) {
    const existing = await storage.findMatchByReports(
      lostReport.id,
      foundReport.id
    );
    if (existing) {
      processedMatchIds.add(existing.id);
    }

    if (existing && PROTECTED_MATCH_STATUSES.has(existing.status)) {
      continue;
    }

    if (existing) {
      const existingClaim = await storage.getClaimByMatchId(existing.id);
      if (existingClaim) {
        // Never dismiss or reactivate a match linked to an active or historical claim
        continue;
      }
    }

    const shouldRecalculate =
      Boolean(existing) &&
      (recalculateExisting ||
        (Boolean(lostReport.imageId && foundReport.imageId) &&
          !existing?.aiVisualComparisonUsed &&
          gemini.isConfigured()));

    if (existing && !shouldRecalculate) {
      continue;
    }

    let imageSimilarity: number | null = null;
    let imageRationale: string | undefined;
    let aiVisualComparisonUsed = false;
    let imageComparisonStatus: ImageComparisonStatus = "missing_photo";
    let imageComparisonNote =
      "At least one report does not include an uploaded photo.";

    const bothHaveImages = Boolean(lostReport.imageId && foundReport.imageId);
    const hasDeadlineHeadroom =
      !deadlineAt || Date.now() < deadlineAt - 2500;

    if (bothHaveImages) {
      if (!gemini.isConfigured()) {
        imageComparisonStatus = "ai_unavailable";
        imageComparisonNote =
          "Both reports have photos, but Gemini API credentials are not configured.";
      } else if (prelim.overallScore < 0.25) {
        imageComparisonStatus = "skipped_low_text";
        imageComparisonNote =
          "Both reports have photos, but text/location/time pre-filter fell below comparison threshold.";
      } else if (!hasDeadlineHeadroom) {
        imageComparisonStatus = "ai_unavailable";
        imageComparisonNote =
          "Skipped visual comparison to preserve serverless request deadline budget; retry analysis if needed.";
      } else if (aiVisualComparisons >= MAX_AI_VISUAL_COMPARISONS_PER_RUN) {
        imageComparisonStatus = "ai_unavailable";
        imageComparisonNote =
          "Skipped image comparison due to per-submission visual call budget.";
      } else {
        const [lostImg, foundImg] = await Promise.all([
          storage.getImageById(lostReport.imageId!),
          storage.getImageById(foundReport.imageId!),
        ]);

        if (lostImg && foundImg) {
          try {
            const visual = await gemini.compareItemImages({
              lostImageBase64: lostImg.dataBase64,
              lostImageMimeType: lostImg.mimeType,
              foundImageBase64: foundImg.dataBase64,
              foundImageMimeType: foundImg.mimeType,
              lostItemName: lostReport.itemName,
              foundItemName: foundReport.itemName,
              deadlineAt,
            });
            imageSimilarity = visual.similarityScore;
            imageRationale = visual.rationale;
            aiVisualComparisonUsed = true;
            aiVisualComparisons += 1;
            imageComparisonStatus = "completed";
            imageComparisonNote = `Visual comparison completed (${visual.meta.modelUsed}).`;
          } catch (err) {
            imageSimilarity = null;
            imageComparisonStatus = "ai_unavailable";
            imageComparisonNote =
              err instanceof Error
                ? `Both reports have photos, but Gemini visual comparison failed (${err.message}).`
                : "Both reports have photos, but Gemini visual comparison failed.";
          }
        }
      }
    }

    const hasSensitiveVisual =
      isReportEffectivelySensitive(lostReport) ||
      isReportEffectivelySensitive(foundReport);

    const finalScore = computeMatchScore({
      lostReport,
      foundReport,
      imageSimilarity,
      imageRationale: hasSensitiveVisual ? undefined : imageRationale,
    });

    if (existing) {
      const belowThreshold = finalScore.overallScore < cfg.matchThreshold;
      const wasDismissed = existing.status === "dismissed";
      const reactivated = wasDismissed && !belowThreshold;
      const updated = await storage.updateMatch(existing.id, {
        overallScore: finalScore.overallScore,
        factorScores: finalScore.factorScores,
        weightsUsed: finalScore.weightsUsed,
        explanation: belowThreshold
          ? `${finalScore.explanation} (Dismissed after edit/recalculation because score dropped below ${(cfg.matchThreshold * 100).toFixed(0)}% threshold.)`
          : finalScore.explanation,
        aiVisualComparisonUsed,
        imageComparisonStatus,
        imageComparisonNote:
          hasSensitiveVisual && imageComparisonStatus === "completed"
            ? "Visual comparison completed (protected item details hidden)."
            : imageComparisonNote,
        disclaimer: finalScore.disclaimer,
        ...(belowThreshold
          ? { status: "dismissed" }
          : wasDismissed
            ? { status: "potential_match" }
            : {}),
      });
      if (updated) {
        updatedMatches.push(updated);
        if (updated.status === "dismissed") {
          dismissedMatches.push(updated);
        } else if (reactivated) {
          reactivatedMatches.push(updated);
        }
      }
      continue;
    }

    if (finalScore.overallScore >= cfg.matchThreshold) {
      const now = new Date().toISOString();
      const canonicalMatchId = `match_${lostReport.id}__${foundReport.id}`;
      const matchRecord: MatchRecord = {
        id: canonicalMatchId,
        lostReportId: lostReport.id,
        foundReportId: foundReport.id,
        lostUserId: lostReport.userId,
        foundUserId: foundReport.userId,
        isDemo: Boolean(lostReport.isDemo || foundReport.isDemo),
        ...(sourceReport.demoWorkspaceId
          ? { demoWorkspaceId: sourceReport.demoWorkspaceId }
          : {}),
        overallScore: finalScore.overallScore,
        factorScores: finalScore.factorScores,
        weightsUsed: finalScore.weightsUsed,
        explanation: finalScore.explanation,
        aiVisualComparisonUsed,
        imageComparisonStatus,
        imageComparisonNote,
        disclaimer: finalScore.disclaimer,
        status: "potential_match",
        createdAt: now,
        updatedAt: now,
      };
      const saved = await storage.createMatch(matchRecord);
      createdMatches.push(saved);
    }
  }

  // Reconcile any existing unvisited matches (e.g. categories became incompatible after edit)
  if (recalculateExisting) {
    const existingMatches = await storage.listMatchesByReportId(sourceReport.id);
    for (const existing of existingMatches) {
      if (
        processedMatchIds.has(existing.id) ||
        PROTECTED_MATCH_STATUSES.has(existing.status) ||
        existing.status === "dismissed"
      ) {
        continue;
      }

      const existingClaim = await storage.getClaimByMatchId(existing.id);
      if (existingClaim) {
        continue;
      }

      const otherId =
        existing.lostReportId === sourceReport.id
          ? existing.foundReportId
          : existing.lostReportId;
      const otherReport = await storage.getReportById(otherId);
      const stillCompatible =
        otherReport &&
        !otherReport.isArchived &&
        !INELIGIBLE_REPORT_STATUSES.has(otherReport.status) &&
        areCategoriesCompatible(sourceReport.category, otherReport.category);

      if (!stillCompatible) {
        const dismissed = await storage.updateMatch(existing.id, {
          status: "dismissed",
          explanation:
            "Match dismissed because the items are no longer compatible after report updates.",
        });
        if (dismissed) {
          updatedMatches.push(dismissed);
          dismissedMatches.push(dismissed);
        }
      }
    }
  }

  // Reconcile report status if all matches became dismissed while report was "potential_match"
  if (dismissedMatches.length > 0 && sourceReport.status === "potential_match") {
    const remainingMatches = await storage.listMatchesByReportId(sourceReport.id);
    const hasActive = remainingMatches.some(
      (m) =>
        m.status !== "dismissed" &&
        m.status !== "rejected" &&
        m.status !== "cancelled"
    );
    if (!hasActive) {
      await storage.updateReport(sourceReport.id, { status: "reported" });
    }
  }

  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...eventMeta,
    agentName: "MatchDetectiveAgent",
    action: recalculateExisting ? "recalculate_matches" : "candidate_matching",
    status: "completed",
    summary: `Evaluated ${rankedCandidates.length} compatible ${oppositeType} candidate(s) for "${sourceReport.itemName}"; created ${createdMatches.length} new match(es), updated ${updatedMatches.length} (${dismissedMatches.length} dismissed).`,
    details: {
      evaluatedCandidates: rankedCandidates.length,
      createdMatches: createdMatches.length,
      updatedMatches: updatedMatches.length,
      dismissedMatches: dismissedMatches.length,
      aiVisualComparisons,
      threshold: cfg.matchThreshold,
    },
    relatedReportId: sourceReport.id,
    durationMs: Date.now() - start,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);

  return {
    createdMatches,
    updatedMatches,
    reactivatedMatches,
    dismissedMatches,
    evaluatedCandidates: rankedCandidates.length,
    event,
  };
}
