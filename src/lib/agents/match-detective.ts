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
import { buildReportEventScope, createAgentEvent } from "./event-builder";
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

interface VisualEvaluationResult {
  imageSimilarity: number | null;
  imageRationale?: string;
  aiVisualComparisonUsed: boolean;
  imageComparisonStatus: ImageComparisonStatus;
  imageComparisonNote: string;
  usedGeminiCall: boolean;
}

function selectRankedCandidates(
  sourceReport: ReportRecord,
  allCandidates: ReportRecord[]
) {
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

  return compatible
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
}

async function evaluatePairVisualSimilarity(params: {
  lostReport: ReportRecord;
  foundReport: ReportRecord;
  prelimScore: number;
  aiVisualComparisons: number;
  deadlineAt?: number;
  storage: StorageAdapter;
  gemini: GeminiProvider;
}): Promise<VisualEvaluationResult> {
  const {
    lostReport,
    foundReport,
    prelimScore,
    aiVisualComparisons,
    deadlineAt,
    storage,
    gemini,
  } = params;

  const baseFailure = (
    status: ImageComparisonStatus,
    note: string
  ): VisualEvaluationResult => ({
    imageSimilarity: null,
    aiVisualComparisonUsed: false,
    imageComparisonStatus: status,
    imageComparisonNote: note,
    usedGeminiCall: false,
  });

  if (!lostReport.imageId || !foundReport.imageId) {
    return baseFailure(
      "missing_photo",
      "At least one report does not include an uploaded photo."
    );
  }
  if (!gemini.isConfigured()) {
    return baseFailure(
      "ai_unavailable",
      "Both reports have photos, but Gemini API credentials are not configured."
    );
  }
  if (prelimScore < 0.25) {
    return baseFailure(
      "skipped_low_text",
      "Both reports have photos, but text/location/time pre-filter fell below comparison threshold."
    );
  }
  if (deadlineAt && Date.now() >= deadlineAt - 2500) {
    return baseFailure(
      "ai_unavailable",
      "Skipped visual comparison to preserve serverless request deadline budget; retry analysis if needed."
    );
  }
  if (aiVisualComparisons >= MAX_AI_VISUAL_COMPARISONS_PER_RUN) {
    return baseFailure(
      "ai_unavailable",
      "Skipped image comparison due to per-submission visual call budget."
    );
  }

  const [lostImg, foundImg] = await Promise.all([
    storage.getImageById(lostReport.imageId),
    storage.getImageById(foundReport.imageId),
  ]);
  if (!lostImg || !foundImg) {
    return baseFailure(
      "missing_photo",
      "At least one report does not include an uploaded photo."
    );
  }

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
    return {
      imageSimilarity: visual.similarityScore,
      imageRationale: visual.rationale,
      aiVisualComparisonUsed: true,
      imageComparisonStatus: "completed",
      imageComparisonNote: `Visual comparison completed (${visual.meta.modelUsed}).`,
      usedGeminiCall: true,
    };
  } catch (err) {
    return baseFailure(
      "ai_unavailable",
      err instanceof Error
        ? `Both reports have photos, but Gemini visual comparison failed (${err.message}).`
        : "Both reports have photos, but Gemini visual comparison failed."
    );
  }
}

async function reconcileUnvisitedMatches(params: {
  sourceReport: ReportRecord;
  processedMatchIds: Set<string>;
  storage: StorageAdapter;
  updatedMatches: MatchRecord[];
  dismissedMatches: MatchRecord[];
}): Promise<void> {
  const {
    sourceReport,
    processedMatchIds,
    storage,
    updatedMatches,
    dismissedMatches,
  } = params;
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
    if (existingClaim) continue;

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

async function persistMatchEvaluationResult(params: {
  existing: MatchRecord | null;
  lostReport: ReportRecord;
  foundReport: ReportRecord;
  sourceReport: ReportRecord;
  visual: VisualEvaluationResult;
  hasSensitiveVisual: boolean;
  matchThreshold: number;
  storage: StorageAdapter;
  createdMatches: MatchRecord[];
  updatedMatches: MatchRecord[];
  reactivatedMatches: MatchRecord[];
  dismissedMatches: MatchRecord[];
}): Promise<void> {
  const {
    existing,
    lostReport,
    foundReport,
    sourceReport,
    visual,
    hasSensitiveVisual,
    matchThreshold,
    storage,
    createdMatches,
    updatedMatches,
    reactivatedMatches,
    dismissedMatches,
  } = params;

  const finalScore = computeMatchScore({
    lostReport,
    foundReport,
    imageSimilarity: visual.imageSimilarity,
    imageRationale: hasSensitiveVisual ? undefined : visual.imageRationale,
  });

  if (existing) {
    const belowThreshold = finalScore.overallScore < matchThreshold;
    const wasDismissed = existing.status === "dismissed";
    const reactivated = wasDismissed && !belowThreshold;
    const updated = await storage.updateMatch(existing.id, {
      overallScore: finalScore.overallScore,
      factorScores: finalScore.factorScores,
      weightsUsed: finalScore.weightsUsed,
      explanation: belowThreshold
        ? `${finalScore.explanation} (Dismissed after edit/recalculation because score dropped below ${(matchThreshold * 100).toFixed(0)}% threshold.)`
        : finalScore.explanation,
      aiVisualComparisonUsed: visual.aiVisualComparisonUsed,
      imageComparisonStatus: visual.imageComparisonStatus,
      imageComparisonNote:
        hasSensitiveVisual && visual.imageComparisonStatus === "completed"
          ? "Visual comparison completed (protected item details hidden)."
          : visual.imageComparisonNote,
      disclaimer: finalScore.disclaimer,
      ...(belowThreshold
        ? { status: "dismissed" }
        : wasDismissed
          ? { status: "potential_match" }
          : {}),
    });
    if (updated) {
      updatedMatches.push(updated);
      if (updated.status === "dismissed") dismissedMatches.push(updated);
      else if (reactivated) reactivatedMatches.push(updated);
    }
    return;
  }

  if (finalScore.overallScore >= matchThreshold) {
    const now = new Date().toISOString();
    const saved = await storage.createMatch({
      id: `match_${lostReport.id}__${foundReport.id}`,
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
      aiVisualComparisonUsed: visual.aiVisualComparisonUsed,
      imageComparisonStatus: visual.imageComparisonStatus,
      imageComparisonNote: visual.imageComparisonNote,
      disclaimer: finalScore.disclaimer,
      status: "potential_match",
      createdAt: now,
      updatedAt: now,
    });
    createdMatches.push(saved);
  }
}

async function reconcileSourceReportStatus(
  sourceReport: ReportRecord,
  dismissedCount: number,
  storage: StorageAdapter
): Promise<void> {
  if (dismissedCount === 0 || sourceReport.status !== "potential_match") return;
  const remaining = await storage.listMatchesByReportId(sourceReport.id);
  const hasActive = remaining.some(
    (m) =>
      m.status !== "dismissed" &&
      m.status !== "rejected" &&
      m.status !== "cancelled"
  );
  if (!hasActive) {
    await storage.updateReport(sourceReport.id, { status: "reported" });
  }
}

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
  const eventScope = buildReportEventScope(sourceReport);

  if (
    sourceReport.isArchived ||
    INELIGIBLE_REPORT_STATUSES.has(sourceReport.status)
  ) {
    const event = createAgentEvent({
      workflowId,
      ...eventScope,
      agentName: "MatchDetectiveAgent",
      action: "skip_ineligible_report",
      status: "skipped",
      summary: `Skipped candidate matching for "${sourceReport.itemName}" because its status (${sourceReport.status}) is closed or terminal.`,
      relatedReportId: sourceReport.id,
      startedAt: start,
    });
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

  const rankedCandidates = selectRankedCandidates(sourceReport, allCandidates);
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
    if (existing) processedMatchIds.add(existing.id);

    if (existing && PROTECTED_MATCH_STATUSES.has(existing.status)) continue;
    if (existing && (await storage.getClaimByMatchId(existing.id))) continue;

    const shouldRecalculate =
      Boolean(existing) &&
      (recalculateExisting ||
        (Boolean(lostReport.imageId && foundReport.imageId) &&
          !existing?.aiVisualComparisonUsed &&
          gemini.isConfigured()));

    if (existing && !shouldRecalculate) continue;

    const visual = await evaluatePairVisualSimilarity({
      lostReport,
      foundReport,
      prelimScore: prelim.overallScore,
      aiVisualComparisons,
      deadlineAt,
      storage,
      gemini,
    });
    if (visual.usedGeminiCall) aiVisualComparisons += 1;

    await persistMatchEvaluationResult({
      existing,
      lostReport,
      foundReport,
      sourceReport,
      visual,
      hasSensitiveVisual:
        isReportEffectivelySensitive(lostReport) ||
        isReportEffectivelySensitive(foundReport),
      matchThreshold: cfg.matchThreshold,
      storage,
      createdMatches,
      updatedMatches,
      reactivatedMatches,
      dismissedMatches,
    });
  }

  if (recalculateExisting) {
    await reconcileUnvisitedMatches({
      sourceReport,
      processedMatchIds,
      storage,
      updatedMatches,
      dismissedMatches,
    });
  }

  await reconcileSourceReportStatus(
    sourceReport,
    dismissedMatches.length,
    storage
  );

  const event = createAgentEvent({
    workflowId,
    ...eventScope,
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
    startedAt: start,
  });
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
