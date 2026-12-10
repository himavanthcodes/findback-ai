import { areCategoriesCompatible } from "../ai/deterministic";
import type { GeminiProvider } from "../ai/gemini";
import { getAppConfig } from "../config";
import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  MatchRecord,
  ReportRecord,
} from "../types";
import { computeMatchScore } from "./scoring";

export interface MatchDetectiveOutput {
  createdMatches: MatchRecord[];
  evaluatedCandidates: number;
  event: AgentEventRecord;
}

/**
 * Agent 2 — Match Detective Agent
 * Pre-filters compatible opposite-type candidates before invoking Gemini image comparison,
 * calculates explainable scores, and prevents duplicate match records.
 */
export async function runMatchDetectiveAgent(params: {
  sourceReport: ReportRecord;
  storage: StorageAdapter;
  gemini: GeminiProvider;
  workflowId: string;
}): Promise<MatchDetectiveOutput> {
  const start = Date.now();
  const { sourceReport, storage, gemini, workflowId } = params;
  const cfg = getAppConfig();

  const oppositeType = sourceReport.type === "lost" ? "found" : "lost";
  const allCandidates = await storage.listReports({ type: oppositeType });

  // Filter incompatible or inactive candidates before any expensive AI request
  const eligibleCandidates = allCandidates.filter((candidate) => {
    if (candidate.userId === sourceReport.userId) return false;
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
  let aiVisualComparisons = 0;

  for (const candidate of eligibleCandidates) {
    const lostReport = sourceReport.type === "lost" ? sourceReport : candidate;
    const foundReport =
      sourceReport.type === "found" ? sourceReport : candidate;

    // Duplicate match prevention
    const existing = await storage.findMatchByReports(
      lostReport.id,
      foundReport.id
    );
    if (existing) {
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

    const bothHaveImages = Boolean(lostReport.imageId && foundReport.imageId);
    if (
      bothHaveImages &&
      gemini.isConfigured() &&
      prelim.overallScore >= 0.25 &&
      aiVisualComparisons < 3 // bounded AI visual calls per report submission
    ) {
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
        } catch {
          // Graceful fallback: omit artificial image similarity and re-normalize weights
          imageSimilarity = null;
        }
      }
    }

    const finalScore = computeMatchScore({
      lostReport,
      foundReport,
      imageSimilarity,
      imageRationale,
    });

    if (finalScore.overallScore >= cfg.matchThreshold) {
      const now = new Date().toISOString();
      const matchRecord: MatchRecord = {
        id: `match_${crypto.randomUUID()}`,
        lostReportId: lostReport.id,
        foundReportId: foundReport.id,
        lostUserId: lostReport.userId,
        foundUserId: foundReport.userId,
        overallScore: finalScore.overallScore,
        factorScores: finalScore.factorScores,
        weightsUsed: finalScore.weightsUsed,
        explanation: finalScore.explanation,
        aiVisualComparisonUsed,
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
    action: "candidate_matching",
    status: "completed",
    summary: `Evaluated ${eligibleCandidates.length} compatible ${oppositeType} candidate(s) for "${sourceReport.itemName}"; created ${createdMatches.length} potential match(es).`,
    details: {
      evaluatedCandidates: eligibleCandidates.length,
      createdMatches: createdMatches.length,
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
    evaluatedCandidates: eligibleCandidates.length,
    event,
  };
}
