import { areCategoriesCompatible } from "../ai/deterministic";
import type { GeminiProvider } from "../ai/gemini";
import { getAppConfig } from "../config";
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
  evaluatedCandidates: number;
  event: AgentEventRecord;
}

/**
 * Agent 2 — Match Detective Agent
 * Pre-filters compatible opposite-type candidates before invoking Gemini image comparison,
 * calculates explainable scores, recalculates existing matches on reanalysis,
 * and prevents duplicate match records.
 */
export async function runMatchDetectiveAgent(params: {
  sourceReport: ReportRecord;
  storage: StorageAdapter;
  gemini: GeminiProvider;
  workflowId: string;
  recalculateExisting?: boolean;
}): Promise<MatchDetectiveOutput> {
  const start = Date.now();
  const {
    sourceReport,
    storage,
    gemini,
    workflowId,
    recalculateExisting = false,
  } = params;
  const cfg = getAppConfig();

  const oppositeType = sourceReport.type === "lost" ? "found" : "lost";
  const allCandidates = await storage.listReports({ type: oppositeType });

  // Filter incompatible, archived, demo-mismatched, or inactive candidates before any expensive AI request
  const eligibleCandidates = allCandidates.filter((candidate) => {
    if (candidate.userId === sourceReport.userId) return false;
    if (Boolean(candidate.isDemo) !== Boolean(sourceReport.isDemo)) return false;
    if (candidate.isArchived || sourceReport.isArchived) return false;
    if (
      candidate.status === "recovered" ||
      candidate.status === "cancelled" ||
      candidate.status === "rejected"
    ) {
      return false;
    }
    return areCategoriesCompatible(sourceReport.category, candidate.category);
  });

  const createdMatches: MatchRecord[] = [];
  const updatedMatches: MatchRecord[] = [];
  let aiVisualComparisons = 0;

  for (const candidate of eligibleCandidates) {
    const lostReport = sourceReport.type === "lost" ? sourceReport : candidate;
    const foundReport =
      sourceReport.type === "found" ? sourceReport : candidate;

    const existing = await storage.findMatchByReports(
      lostReport.id,
      foundReport.id
    );

    const shouldRecalculate =
      Boolean(existing) &&
      (recalculateExisting ||
        (Boolean(lostReport.imageId && foundReport.imageId) &&
          !existing?.aiVisualComparisonUsed &&
          gemini.isConfigured()));

    if (existing && !shouldRecalculate) {
      continue;
    }

    // Preliminary deterministic screen before invoking expensive multimodal Gemini pair comparison
    const prelim = computeMatchScore({
      lostReport,
      foundReport,
      imageSimilarity: null,
    });

    let imageSimilarity: number | null = null;
    let imageRationale: string | undefined;
    let aiVisualComparisonUsed = false;
    let imageComparisonStatus: ImageComparisonStatus = "missing_photo";
    let imageComparisonNote =
      "At least one report does not include an uploaded photo.";

    const bothHaveImages = Boolean(lostReport.imageId && foundReport.imageId);
    if (bothHaveImages) {
      if (!gemini.isConfigured()) {
        imageComparisonStatus = "ai_unavailable";
        imageComparisonNote =
          "Both reports have photos, but Gemini API credentials are not configured.";
      } else if (prelim.overallScore < 0.25) {
        imageComparisonStatus = "skipped_low_text";
        imageComparisonNote =
          "Both reports have photos, but text/location/time pre-filter fell below comparison threshold.";
      } else if (aiVisualComparisons >= 3) {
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

    const finalScore = computeMatchScore({
      lostReport,
      foundReport,
      imageSimilarity,
      imageRationale,
    });

    if (existing) {
      const updated = await storage.updateMatch(existing.id, {
        overallScore: finalScore.overallScore,
        factorScores: finalScore.factorScores,
        weightsUsed: finalScore.weightsUsed,
        explanation: finalScore.explanation,
        aiVisualComparisonUsed,
        imageComparisonStatus,
        imageComparisonNote,
        disclaimer: finalScore.disclaimer,
      });
      if (updated) {
        updatedMatches.push(updated);
      }
      continue;
    }

    if (finalScore.overallScore >= cfg.matchThreshold) {
      const now = new Date().toISOString();
      const matchRecord: MatchRecord = {
        id: `match_${crypto.randomUUID()}`,
        lostReportId: lostReport.id,
        foundReportId: foundReport.id,
        lostUserId: lostReport.userId,
        foundUserId: foundReport.userId,
        isDemo: Boolean(lostReport.isDemo || foundReport.isDemo),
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

  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    agentName: "MatchDetectiveAgent",
    action: recalculateExisting ? "recalculate_matches" : "candidate_matching",
    status: "completed",
    summary: `Evaluated ${eligibleCandidates.length} compatible ${oppositeType} candidate(s) for "${sourceReport.itemName}"; created ${createdMatches.length} new match(es), updated ${updatedMatches.length} existing match(es).`,
    details: {
      evaluatedCandidates: eligibleCandidates.length,
      createdMatches: createdMatches.length,
      updatedMatches: updatedMatches.length,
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
    evaluatedCandidates: eligibleCandidates.length,
    event,
  };
}
