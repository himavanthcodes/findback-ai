import { getGeminiProvider, type GeminiProvider } from "../ai/gemini";
import { AGENT_PIPELINE_DEADLINE_MS } from "../config";
import { getStorage } from "../storage";
import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  ReportRecord,
} from "../types";
import { WorkflowTransactionError } from "../workflow-transitions";
import { runItemIntelligenceAgent } from "./item-intelligence";
import { runMatchDetectiveAgent } from "./match-detective";
import { coordinateMatchesCreated } from "./recovery-coordinator";

export class WorkflowError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "WorkflowError";
    this.statusCode = statusCode;
  }
}

export function rethrowWorkflowError(err: unknown): never {
  if (err instanceof WorkflowError) throw err;
  if (err instanceof WorkflowTransactionError) {
    throw new WorkflowError(err.message, err.statusCode);
  }
  throw err;
}

export function assertActorReportAccess(
  report: ReportRecord | null,
  actorId: string,
  actorDemoWorkspaceId?: string,
  actionLabel = "access this report"
): asserts report is ReportRecord {
  if (!report) {
    throw new WorkflowError("Report not found.", 404);
  }
  if (report.userId !== actorId) {
    throw new WorkflowError(`Only the report owner can ${actionLabel}.`, 403);
  }
  if (
    report.isDemo &&
    actorDemoWorkspaceId !== undefined &&
    (report.demoWorkspaceId || "") !== actorDemoWorkspaceId
  ) {
    throw new WorkflowError(
      "Demo workspace isolation prevents accessing this report.",
      403
    );
  }
}

export type ReportEditableFields = Partial<
  Pick<
    ReportRecord,
    | "itemName"
    | "category"
    | "description"
    | "color"
    | "brand"
    | "location"
    | "eventDateTime"
    | "additionalInfo"
    | "privateCharacteristics"
    | "handoverInstructions"
    | "isSensitiveDocument"
  >
>;

export interface ReportReplacementImage {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  dataBase64: string;
  sizeBytes: number;
}

interface ReportUpdateResult {
  report: ReportRecord;
  reanalyzed: boolean;
  updatedMatches: number;
  events: AgentEventRecord[];
}

function buildReportEventMeta(report: ReportRecord) {
  return {
    isDemo: Boolean(report.isDemo),
    ...(report.demoWorkspaceId
      ? { demoWorkspaceId: report.demoWorkspaceId }
      : {}),
    participantIds: [report.userId],
  };
}

async function handleReportArchive(
  existing: ReportRecord,
  storage: StorageAdapter,
  workflowId: string,
  opStart: number
): Promise<ReportUpdateResult> {
  const archived =
    (await storage.updateReport(existing.id, { isArchived: true })) ?? existing;
  const evt: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...buildReportEventMeta(existing),
    agentName: "RecoveryCoordinatorAgent",
    action: "report_archived",
    status: "completed",
    summary: `Archived report "${existing.itemName}" while preserving audit history.`,
    relatedReportId: existing.id,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(evt);
  return { report: archived, reanalyzed: false, updatedMatches: 0, events: [evt] };
}

async function handleReportWithdraw(
  existing: ReportRecord,
  actorId: string,
  actorDemoWorkspaceId: string | undefined,
  storage: StorageAdapter,
  workflowId: string,
  opStart: number
): Promise<ReportUpdateResult> {
  let withdrawnRes;
  try {
    withdrawnRes = await storage.withdrawReportAtomic({
      reportId: existing.id,
      actorId,
      actorDemoWorkspaceId,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  const evt: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...buildReportEventMeta(existing),
    agentName: "RecoveryCoordinatorAgent",
    action: "report_withdrawn",
    status: "completed",
    summary: `Atomically withdrew report "${existing.itemName}" (${withdrawnRes.cancelledMatchIds.length} match(es), ${withdrawnRes.cancelledClaimIds.length} claim(s) cancelled).`,
    relatedReportId: existing.id,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(evt);
  return {
    report: withdrawnRes.report,
    reanalyzed: false,
    updatedMatches: 0,
    events: [evt],
  };
}

function assertEditableReportState(
  existing: ReportRecord,
  patch: ReportEditableFields,
  imageAction: "keep" | "remove" | "replace" | undefined,
  hasActiveClaim: boolean
): void {
  if (
    existing.isArchived ||
    existing.status === "approved" ||
    existing.status === "recovered" ||
    existing.status === "cancelled"
  ) {
    throw new WorkflowError(
      `Reports in '${existing.status}' status or archived state cannot be edited; archive instead.`,
      409
    );
  }

  if (!hasActiveClaim) return;

  if (
    patch.privateCharacteristics !== undefined &&
    patch.privateCharacteristics !== existing.privateCharacteristics
  ) {
    throw new WorkflowError(
      "Private verification evidence cannot be altered while an active claim is in progress.",
      409
    );
  }
  if (
    (patch.category !== undefined && patch.category !== existing.category) ||
    (patch.itemName !== undefined && patch.itemName !== existing.itemName) ||
    (patch.isSensitiveDocument === false && existing.isSensitiveDocument) ||
    (imageAction && imageAction !== "keep")
  ) {
    throw new WorkflowError(
      "Core identifying fields, sensitivity locks, or photos cannot be changed while an active claim is under verification/review.",
      409
    );
  }
}

async function applyReportImageUpdate(params: {
  existing: ReportRecord;
  imageAction?: "keep" | "remove" | "replace";
  newImage?: ReportReplacementImage | null;
  sensitivityPatch?: boolean;
  isSensitive: boolean;
  storage: StorageAdapter;
}): Promise<{
  imageId: string | null;
  imageMimeType: string | null;
  imageChanged: boolean;
}> {
  const {
    existing,
    imageAction,
    newImage,
    sensitivityPatch,
    isSensitive,
    storage,
  } = params;

  if (imageAction === "remove" && existing.imageId) {
    await storage.deleteImage(existing.imageId);
    return { imageId: null, imageMimeType: null, imageChanged: true };
  }

  if (imageAction === "replace" && newImage) {
    const newImgId = `img_${crypto.randomUUID()}`;
    const newRecord: ImageRecord = {
      id: newImgId,
      ownerId: existing.userId,
      reportId: existing.id,
      isDemo: Boolean(existing.isDemo),
      ...(existing.demoWorkspaceId
        ? { demoWorkspaceId: existing.demoWorkspaceId }
        : {}),
      mimeType: newImage.mimeType,
      sizeBytes: newImage.sizeBytes,
      dataBase64: newImage.dataBase64,
      isSensitive,
      createdAt: new Date().toISOString(),
    };
    await storage.saveImage(newRecord);
    if (existing.imageId) {
      await storage.deleteImage(existing.imageId);
    }
    return {
      imageId: newImgId,
      imageMimeType: newImage.mimeType,
      imageChanged: true,
    };
  }

  if (existing.imageId && sensitivityPatch !== undefined) {
    await storage.updateImage(existing.imageId, { isSensitive });
  }
  return {
    imageId: existing.imageId,
    imageMimeType: existing.imageMimeType,
    imageChanged: false,
  };
}

export async function orchestrateUpdateReport(params: {
  reportId: string;
  actorId: string;
  actorDemoWorkspaceId?: string;
  action: "edit" | "withdraw" | "archive";
  patch?: ReportEditableFields;
  imageAction?: "keep" | "remove" | "replace";
  newImage?: ReportReplacementImage | null;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<ReportUpdateResult> {
  const opStart = Date.now();
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const existing = await storage.getReportById(params.reportId);

  assertActorReportAccess(
    existing,
    params.actorId,
    params.actorDemoWorkspaceId,
    "modify this report"
  );

  const workflowId = `wf_${crypto.randomUUID()}`;
  if (params.action === "archive") {
    return handleReportArchive(existing, storage, workflowId, opStart);
  }
  if (params.action === "withdraw") {
    return handleReportWithdraw(
      existing,
      params.actorId,
      params.actorDemoWorkspaceId,
      storage,
      workflowId,
      opStart
    );
  }

  const relatedMatches = await storage.listMatchesByReportId(existing.id);
  const relatedClaims: ClaimRecord[] = [];
  for (const m of relatedMatches) {
    const c = await storage.getClaimByMatchId(m.id);
    if (c) relatedClaims.push(c);
  }
  const hasActiveClaim = relatedClaims.some(
    (c) => c.status !== "rejected" && c.status !== "cancelled"
  );

  const patch = params.patch || {};
  assertEditableReportState(existing, patch, params.imageAction, hasActiveClaim);

  const explicitlySensitive =
    patch.isSensitiveDocument !== undefined
      ? patch.isSensitiveDocument
      : (existing.userMarkedSensitive ?? existing.isSensitiveDocument);
  const isSensitive =
    Boolean(explicitlySensitive) ||
    (patch.category ?? existing.category) === "id_cards_documents";

  const imageUpdate = await applyReportImageUpdate({
    existing,
    imageAction: params.imageAction,
    newImage: params.newImage,
    sensitivityPatch: patch.isSensitiveDocument,
    isSensitive,
    storage,
  });

  const relevanceFieldsChanged =
    imageUpdate.imageChanged ||
    (patch.itemName !== undefined && patch.itemName !== existing.itemName) ||
    (patch.category !== undefined && patch.category !== existing.category) ||
    (patch.description !== undefined &&
      patch.description !== existing.description) ||
    (patch.color !== undefined && patch.color !== existing.color) ||
    (patch.brand !== undefined && patch.brand !== existing.brand) ||
    (patch.additionalInfo !== undefined &&
      patch.additionalInfo !== existing.additionalInfo);

  const locationOrTimeChanged =
    (patch.location !== undefined && patch.location !== existing.location) ||
    (patch.eventDateTime !== undefined &&
      patch.eventDateTime !== existing.eventDateTime);

  const updatedReport =
    (await storage.updateReport(existing.id, {
      ...patch,
      ...(patch.eventDateTime
        ? { eventDateTime: new Date(patch.eventDateTime).toISOString() }
        : {}),
      imageId: imageUpdate.imageId,
      imageMimeType: imageUpdate.imageMimeType,
      isSensitiveDocument: isSensitive,
      ...(patch.isSensitiveDocument !== undefined
        ? { userMarkedSensitive: patch.isSensitiveDocument }
        : {}),
      ...(relevanceFieldsChanged ? { aiAnalysisStatus: "pending" } : {}),
    })) ?? existing;

  let current = updatedReport;
  let updatedMatchCount = 0;
  const events: AgentEventRecord[] = [];
  const deadlineAt = Date.now() + AGENT_PIPELINE_DEADLINE_MS;

  if (relevanceFieldsChanged) {
    const intel = await runItemIntelligenceAgent({
      report: updatedReport,
      storage,
      gemini,
      workflowId,
      forceReanalyze: true,
      deadlineAt,
    });
    current = intel.report;
    events.push(intel.event);
  }

  if (relevanceFieldsChanged || locationOrTimeChanged) {
    const matchRes = await runMatchDetectiveAgent({
      sourceReport: current,
      storage,
      gemini,
      workflowId,
      recalculateExisting: true,
      deadlineAt,
    });
    events.push(matchRes.event);
    updatedMatchCount = matchRes.updatedMatches.length;

    if (
      matchRes.createdMatches.length > 0 ||
      matchRes.reactivatedMatches.length > 0
    ) {
      const coordEvt = await coordinateMatchesCreated({
        matches: matchRes.createdMatches,
        reactivatedMatches: matchRes.reactivatedMatches,
        storage,
        workflowId,
      });
      events.push(coordEvt);
    }
    current = (await storage.getReportById(current.id)) ?? current;
  }

  return {
    report: current,
    reanalyzed: relevanceFieldsChanged,
    updatedMatches: updatedMatchCount,
    events,
  };
}

export async function orchestrateDeleteReport(params: {
  reportId: string;
  actorId: string;
  actorDemoWorkspaceId?: string;
  storage?: StorageAdapter;
}): Promise<{ deletedMatches: number; events: AgentEventRecord[] }> {
  const opStart = Date.now();
  const storage = params.storage ?? getStorage();

  let delRes;
  try {
    delRes = await storage.deleteReportAtomic({
      reportId: params.reportId,
      actorId: params.actorId,
      actorDemoWorkspaceId: params.actorDemoWorkspaceId,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId: `wf_${crypto.randomUUID()}`,
    isDemo: delRes.isDemo,
    ...(delRes.demoWorkspaceId ? { demoWorkspaceId: delRes.demoWorkspaceId } : {}),
    participantIds: [params.actorId],
    agentName: "RecoveryCoordinatorAgent",
    action: "report_deleted",
    status: "completed",
    summary: `Atomically deleted report "${delRes.reportItemName}" and cleaned up ${delRes.deletedMatches} match record(s), ${delRes.deletedClaims} claim(s), and notifications while preserving audit history.`,
    relatedReportId: params.reportId,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);

  return { deletedMatches: delRes.deletedMatches, events: [event] };
}
