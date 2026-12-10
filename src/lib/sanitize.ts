import type { ReportRecord, SanitizedReport } from "./types";

export interface SanitizeReportOptions {
  viewerId: string | null;
  isApprovedClaimant?: boolean;
}

/**
 * Redacts private distinguishing characteristics, handover instructions,
 * and sensitive document images unless the viewer is authorized.
 */
export function sanitizeReportForViewer(
  report: ReportRecord,
  options: SanitizeReportOptions
): SanitizedReport {
  const isOwner = Boolean(options.viewerId && options.viewerId === report.userId);
  const canSeeHandover = isOwner || Boolean(options.isApprovedClaimant);
  const imageRestricted =
    Boolean(report.imageId) &&
    report.isSensitiveDocument &&
    !isOwner &&
    !options.isApprovedClaimant;

  return {
    id: report.id,
    userId: report.userId,
    isDemo: Boolean(report.isDemo),
    isArchived: Boolean(report.isArchived),
    type: report.type,
    itemName: report.itemName,
    category: report.category,
    description: report.description,
    color: report.color,
    brand: report.brand,
    location: report.location,
    eventDateTime: report.eventDateTime,
    additionalInfo: report.additionalInfo,
    ...(isOwner && report.type === "found"
      ? { privateCharacteristics: report.privateCharacteristics }
      : {}),
    ...(canSeeHandover && report.type === "found"
      ? { handoverInstructions: report.handoverInstructions }
      : {}),
    isSensitiveDocument: report.isSensitiveDocument,
    hasImage: Boolean(report.imageId),
    imageUrl:
      report.imageId && !imageRestricted
        ? `/api/images/${report.imageId}`
        : null,
    imageRestricted,
    extractedAttributes: report.extractedAttributes,
    aiAnalysisStatus: report.aiAnalysisStatus,
    aiErrorMessage: report.aiErrorMessage,
    status: report.status,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
  };
}
