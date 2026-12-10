import {
  extractAttributesDeterministically,
  hasSensitiveDocumentKeywords,
} from "../ai/deterministic";
import type { GeminiProvider } from "../ai/gemini";
import type { StorageAdapter } from "../storage/types";
import type { AgentEventRecord, ReportRecord } from "../types";

function resolveSensitiveClassification(
  report: ReportRecord,
  suggestedSensitive: boolean
): boolean {
  const combinedText = `${report.itemName} ${report.description} ${report.additionalInfo}`;
  const keywordMatch = hasSensitiveDocumentKeywords(combinedText);

  // Never automatically downgrade an existing or user-marked sensitive classification to public.
  // An item becomes sensitive if user marked it, category is id_cards_documents, keywords match, or AI detects an ID/card.
  return Boolean(
    report.isSensitiveDocument ||
      report.userMarkedSensitive ||
      report.category === "id_cards_documents" ||
      suggestedSensitive ||
      keywordMatch
  );
}

export interface ItemIntelligenceOutput {
  report: ReportRecord;
  event: AgentEventRecord;
}

/**
 * Agent 1 — Item Intelligence Agent
 * Analyzes uploaded images once via Gemini multimodal capabilities,
 * normalizes item attributes, and degrades cleanly when Gemini is unavailable.
 */
export async function runItemIntelligenceAgent(params: {
  report: ReportRecord;
  storage: StorageAdapter;
  gemini: GeminiProvider;
  workflowId: string;
  forceReanalyze?: boolean;
  deadlineAt?: number;
}): Promise<ItemIntelligenceOutput> {
  const start = Date.now();
  const { report, storage, gemini, workflowId, forceReanalyze, deadlineAt } =
    params;

  const eventMeta = {
    isDemo: Boolean(report.isDemo),
    ...(report.demoWorkspaceId ? { demoWorkspaceId: report.demoWorkspaceId } : {}),
    participantIds: [report.userId],
  };

  // Reuse cached extracted attributes unless explicitly retried
  if (
    !forceReanalyze &&
    report.extractedAttributes &&
    report.aiAnalysisStatus === "completed"
  ) {
    const event: AgentEventRecord = {
      id: `evt_${crypto.randomUUID()}`,
      workflowId,
      ...eventMeta,
      agentName: "ItemIntelligenceAgent",
      action: "reuse_cached_attributes",
      status: "skipped",
      summary: `Reused cached item attributes for "${report.itemName}" without redundant Gemini call.`,
      relatedReportId: report.id,
      durationMs: Date.now() - start,
      createdAt: new Date().toISOString(),
    };
    await storage.recordAgentEvent(event);
    return { report, event };
  }

  let imageBase64: string | null = null;
  let imageMimeType: string | null = null;
  if (report.imageId) {
    const img = await storage.getImageById(report.imageId);
    if (img) {
      imageBase64 = img.dataBase64;
      imageMimeType = img.mimeType;
    }
  }

  if (gemini.isConfigured()) {
    try {
      const { attributes, meta } = await gemini.analyzeItem({
        itemName: report.itemName,
        category: report.category,
        description: report.description,
        color: report.color,
        brand: report.brand,
        additionalInfo: report.additionalInfo,
        imageBase64,
        imageMimeType,
        deadlineAt,
      });

      const isSensitive = resolveSensitiveClassification(
        report,
        attributes.suggestedSensitive
      );

      if (report.imageId && isSensitive !== report.isSensitiveDocument) {
        await storage.updateImage(report.imageId, { isSensitive });
      }

      const updated =
        (await storage.updateReport(report.id, {
          extractedAttributes: attributes,
          aiAnalysisStatus: "completed",
          aiErrorMessage: meta.usedFallback
            ? `Analyzed with fallback model (${meta.modelUsed})${
                meta.primaryFailureReason
                  ? `: ${meta.primaryFailureReason}`
                  : ""
              }`
            : null,
          isSensitiveDocument: isSensitive,
        })) ?? report;

      const event: AgentEventRecord = {
        id: `evt_${crypto.randomUUID()}`,
        workflowId,
        ...eventMeta,
        agentName: "ItemIntelligenceAgent",
        action: imageBase64 ? "multimodal_image_and_text_analysis" : "text_attribute_extraction",
        status: "completed",
        summary: `Extracted structured attributes for "${report.itemName}" using ${meta.modelUsed}${
          meta.usedFallback ? " (fallback)" : ""
        }.`,
        details: {
          modelUsed: meta.modelUsed,
          usedFallback: meta.usedFallback,
          hasImage: Boolean(imageBase64),
          sensitiveDetected: isSensitive,
        },
        relatedReportId: report.id,
        durationMs: Date.now() - start,
        createdAt: new Date().toISOString(),
      };
      await storage.recordAgentEvent(event);
      return { report: updated, event };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "Gemini analysis failed.";
      const fallbackAttrs = extractAttributesDeterministically(report);
      const isSensitive = resolveSensitiveClassification(
        report,
        fallbackAttrs.suggestedSensitive
      );
      if (report.imageId && isSensitive !== report.isSensitiveDocument) {
        await storage.updateImage(report.imageId, { isSensitive });
      }
      const updated =
        (await storage.updateReport(report.id, {
          extractedAttributes: fallbackAttrs,
          aiAnalysisStatus: "degraded",
          aiErrorMessage: reason,
          isSensitiveDocument: isSensitive,
        })) ?? report;

      const event: AgentEventRecord = {
        id: `evt_${crypto.randomUUID()}`,
        workflowId,
        ...eventMeta,
        agentName: "ItemIntelligenceAgent",
        action: "deterministic_fallback_extraction",
        status: "degraded",
        summary: `Gemini unavailable (${reason}). Preserved report "${report.itemName}" with deterministic attribute extraction.`,
        details: {
          hasImage: Boolean(imageBase64),
          error: reason,
        },
        relatedReportId: report.id,
        durationMs: Date.now() - start,
        createdAt: new Date().toISOString(),
      };
      await storage.recordAgentEvent(event);
      return { report: updated, event };
    }
  }

  // Gemini unconfigured -> clean deterministic extraction
  const detAttrs = extractAttributesDeterministically(report);
  const isSensitive = resolveSensitiveClassification(
    report,
    detAttrs.suggestedSensitive
  );
  if (report.imageId && isSensitive !== report.isSensitiveDocument) {
    await storage.updateImage(report.imageId, { isSensitive });
  }
  const updated =
    (await storage.updateReport(report.id, {
      extractedAttributes: detAttrs,
      aiAnalysisStatus: "degraded",
      aiErrorMessage:
        "GEMINI_API_KEY is not configured. Using deterministic attribute analysis.",
      isSensitiveDocument: isSensitive,
    })) ?? report;

  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...eventMeta,
    agentName: "ItemIntelligenceAgent",
    action: "deterministic_attribute_extraction",
    status: "degraded",
    summary: `Analyzed "${report.itemName}" deterministically (Gemini credentials not configured).`,
    details: { hasImage: Boolean(imageBase64) },
    relatedReportId: report.id,
    durationMs: Date.now() - start,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);
  return { report: updated, event };
}
