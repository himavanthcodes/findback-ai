import { hasSensitiveDocumentKeywords } from "./ai/deterministic";
import type {
  AgentEventRecord,
  ClaimRecord,
  MatchRecord,
  PublicUser,
  ReportRecord,
  SanitizedClaim,
  SanitizedReport,
} from "./types";

export interface SanitizeReportOptions {
  viewerId: string | null;
  viewerIsDemo?: boolean;
  viewerDemoWorkspaceId?: string;
  isApprovedClaimant?: boolean;
  isMatchedParticipant?: boolean;
}

export function sameDemoCohort(
  a: { isDemo?: boolean; demoWorkspaceId?: string },
  b: { isDemo?: boolean; demoWorkspaceId?: string }
): boolean {
  const aDemo = Boolean(a.isDemo);
  const bDemo = Boolean(b.isDemo);
  if (aDemo !== bDemo) return false;
  if (!aDemo) return true;
  if (a.demoWorkspaceId && b.demoWorkspaceId) {
    return a.demoWorkspaceId === b.demoWorkspaceId;
  }
  return (a.demoWorkspaceId || "") === (b.demoWorkspaceId || "");
}

export function isReportEffectivelySensitive(report: ReportRecord): boolean {
  const keywordMatch = hasSensitiveDocumentKeywords(
    `${report.itemName} ${report.description} ${report.additionalInfo}`
  );
  // Conservative privacy default: any uploaded image not yet classified successfully by Gemini
  // (pending, failed, degraded/unavailable, or missing completed AI extraction) remains restricted.
  const imageUnclassified =
    Boolean(report.imageId) &&
    (report.aiAnalysisStatus === "pending" ||
      report.aiAnalysisStatus === "failed" ||
      report.aiAnalysisStatus === "degraded" ||
      report.extractedAttributes?.source !== "gemini");

  return (
    report.isSensitiveDocument ||
    Boolean(report.userMarkedSensitive) ||
    report.category === "id_cards_documents" ||
    Boolean(report.extractedAttributes?.suggestedSensitive) ||
    keywordMatch ||
    imageUnclassified
  );
}

/**
 * Redacts private distinguishing characteristics, handover instructions,
 * sensitive document images, and AI extracted attributes unless authorized.
 */
export function sanitizeReportForViewer(
  report: ReportRecord,
  options: SanitizeReportOptions
): SanitizedReport {
  const isOwner = Boolean(options.viewerId && options.viewerId === report.userId);
  const isAuthorizedParticipant =
    isOwner || Boolean(options.isApprovedClaimant) || Boolean(options.isMatchedParticipant);

  const effectivelySensitive = isReportEffectivelySensitive(report);
  const imageRestricted =
    Boolean(report.imageId) &&
    effectivelySensitive &&
    !isOwner &&
    !options.isApprovedClaimant;

  let extractedAttributes = report.extractedAttributes;
  if (extractedAttributes) {
    if (effectivelySensitive && !isOwner && !options.isApprovedClaimant) {
      extractedAttributes = null;
    } else if (!isAuthorizedParticipant) {
      extractedAttributes = {
        ...extractedAttributes,
        distinguishingCues: [],
        summary: "Attributes summarized internally for matching.",
      };
    }
  }

  return {
    id: report.id,
    userId: report.userId,
    isDemo: Boolean(report.isDemo),
    ...(report.demoWorkspaceId ? { demoWorkspaceId: report.demoWorkspaceId } : {}),
    isArchived: Boolean(report.isArchived),
    type: report.type,
    itemName: report.itemName,
    category: report.category,
    description: report.description,
    color: report.color,
    brand: report.brand,
    location: report.location,
    eventDateTime: report.eventDateTime,
    additionalInfo: isAuthorizedParticipant
      ? report.additionalInfo
      : effectivelySensitive
        ? ""
        : report.additionalInfo,
    ...(isOwner && report.type === "found"
      ? { privateCharacteristics: report.privateCharacteristics }
      : {}),
    ...(isOwner || (Boolean(options.isApprovedClaimant) && report.type === "found")
      ? report.type === "found"
        ? { handoverInstructions: report.handoverInstructions }
        : {}
      : {}),
    isSensitiveDocument: effectivelySensitive,
    userMarkedSensitive: Boolean(report.userMarkedSensitive),
    hasImage: Boolean(report.imageId),
    imageUrl:
      report.imageId && !imageRestricted
        ? `/api/images/${report.imageId}`
        : null,
    imageRestricted,
    extractedAttributes,
    aiAnalysisStatus: report.aiAnalysisStatus,
    aiErrorMessage: isOwner ? report.aiErrorMessage : null,
    status: report.status,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  };
}

/**
 * Role-aware sanitization for claim responses.
 * Claimants NEVER see internal AI evaluation details (reviewerSummary, matchRatio, etc.),
 * expected answers, private evidence, or unauthorized handover instructions.
 */
export function sanitizeClaimForViewer(
  claim: ClaimRecord,
  viewerId: string | null
): SanitizedClaim {
  const isFinder = Boolean(viewerId && viewerId === claim.finderId);
  const isClaimant = Boolean(viewerId && viewerId === claim.claimantId);
  const isApprovedOrRecovered =
    claim.status === "approved" || claim.status === "recovered";

  if (!isFinder && !isClaimant) {
    return {
      ...claim,
      questions: [],
      answers: [],
      evaluation: null,
      decisionNote: null,
      handoverInstructions: null,
    };
  }

  return {
    ...claim,
    evaluation: isFinder ? claim.evaluation : null,
    handoverInstructions:
      isFinder || (isClaimant && isApprovedOrRecovered)
        ? claim.handoverInstructions
        : null,
  };
}

/**
 * Sanitizes match explanations so raw Gemini visual rationale is redacted
 * when either underlying image is sensitive/restricted/unclassified for the viewer.
 */
export function sanitizeMatchForViewer(
  match: MatchRecord,
  lostReport: ReportRecord | null,
  foundReport: ReportRecord | null,
  viewerId: string | null,
  isApprovedClaimant = false
): MatchRecord {
  const lostRestricted = Boolean(
    lostReport &&
      lostReport.imageId &&
      isReportEffectivelySensitive(lostReport) &&
      viewerId !== lostReport.userId &&
      !isApprovedClaimant
  );
  const foundRestricted = Boolean(
    foundReport &&
      foundReport.imageId &&
      isReportEffectivelySensitive(foundReport) &&
      viewerId !== foundReport.userId &&
      !isApprovedClaimant
  );

  if (!lostRestricted && !foundRestricted) {
    return match;
  }

  return {
    ...match,
    explanation: match.explanation.replace(
      /Visual similarity (\d+%)\s*\([^)]*\)/g,
      "Visual similarity $1 (visual details protected for restricted item)"
    ),
    ...(match.imageComparisonNote
      ? {
          imageComparisonNote:
            match.imageComparisonStatus === "completed"
              ? "Visual comparison completed (protected item details hidden)."
              : match.imageComparisonNote,
        }
      : {}),
  };
}

function scrubPrivateDetails(text: string): string {
  return text
    .replace(/"[^"]+"/g, '"[protected item]"')
    .replace(/\b(rep|claim|match|img|user|ws)_[A-Za-z0-9_-]+\b/g, "[id]");
}

/**
 * Sanitizes agent workflow telemetry based on authentication and workspace isolation.
 */
export function sanitizeAgentEventForViewer(
  event: AgentEventRecord,
  viewer: PublicUser | null
): AgentEventRecord {
  const isParticipant = Boolean(
    viewer &&
      event.participantIds?.includes(viewer.id) &&
      sameDemoCohort(
        { isDemo: viewer.isDemo, demoWorkspaceId: viewer.demoWorkspaceId },
        { isDemo: event.isDemo, demoWorkspaceId: event.demoWorkspaceId }
      )
  );

  if (isParticipant) {
    return event;
  }

  return {
    id: event.id,
    workflowId: event.workflowId,
    isDemo: event.isDemo,
    agentName: event.agentName,
    action: event.action,
    status: event.status,
    summary: scrubPrivateDetails(event.summary),
    details: event.details
      ? {
          ...(typeof event.details.modelUsed === "string"
            ? { modelUsed: event.details.modelUsed }
            : {}),
          ...(typeof event.details.evaluatedCandidates === "number"
            ? { evaluatedCandidates: event.details.evaluatedCandidates }
            : {}),
          ...(typeof event.details.matchesCreated === "number"
            ? { matchesCreated: event.details.matchesCreated }
            : {}),
          ...(typeof event.details.matchesUpdated === "number"
            ? { matchesUpdated: event.details.matchesUpdated }
            : {}),
          ...(typeof event.details.matchesDismissed === "number"
            ? { matchesDismissed: event.details.matchesDismissed }
            : {}),
        }
      : undefined,
    durationMs: event.durationMs,
    createdAt: event.createdAt,
  };
}
