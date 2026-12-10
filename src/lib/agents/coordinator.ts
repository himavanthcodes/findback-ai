import { getGeminiProvider, type GeminiProvider } from "../ai/gemini";
import {
  AGENT_PIPELINE_DEADLINE_MS,
  getAppConfig,
  STATUS_LABELS,
} from "../config";
import { getStorage } from "../storage";
import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  ClaimRecord,
  ImageRecord,
  MatchRecord,
  ReportRecord,
  VerificationAnswer,
} from "../types";
import { WorkflowTransactionError } from "../workflow-transitions";
import { runItemIntelligenceAgent } from "./item-intelligence";
import { runMatchDetectiveAgent } from "./match-detective";
import {
  evaluateClaimAnswersWithAgent,
  generateVerificationQuestionsForClaim,
} from "./ownership-verification";
import {
  coordinateMatchesCreated,
  isReportTransitionAllowed,
  sendNotification,
} from "./recovery-coordinator";

export class WorkflowError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "WorkflowError";
    this.statusCode = statusCode;
  }
}

function rethrowWorkflowError(err: unknown): never {
  if (err instanceof WorkflowError) throw err;
  if (err instanceof WorkflowTransactionError) {
    throw new WorkflowError(err.message, err.statusCode);
  }
  throw err;
}

function assertActorReportAccess(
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

export async function orchestrateNewReport(params: {
  report: ReportRecord;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{
  report: ReportRecord;
  matches: MatchRecord[];
  events: AgentEventRecord[];
}> {
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const workflowId = `wf_${crypto.randomUUID()}`;
  const deadlineAt = Date.now() + AGENT_PIPELINE_DEADLINE_MS;
  const events: AgentEventRecord[] = [];

  const intel = await runItemIntelligenceAgent({
    report: params.report,
    storage,
    gemini,
    workflowId,
    deadlineAt,
  });
  events.push(intel.event);

  const matchRes = await runMatchDetectiveAgent({
    sourceReport: intel.report,
    storage,
    gemini,
    workflowId,
    deadlineAt,
  });
  events.push(matchRes.event);

  const coordEvent = await coordinateMatchesCreated({
    matches: matchRes.createdMatches,
    storage,
    workflowId,
  });
  events.push(coordEvent);

  const latestReport =
    (await storage.getReportById(intel.report.id)) ?? intel.report;

  return {
    report: latestReport,
    matches: matchRes.createdMatches,
    events,
  };
}

export async function orchestrateRetryAnalysis(params: {
  reportId: string;
  actorId: string;
  actorDemoWorkspaceId?: string;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{
  report: ReportRecord;
  matches: MatchRecord[];
  updatedMatches: MatchRecord[];
  events: AgentEventRecord[];
}> {
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const existing = await storage.getReportById(params.reportId);

  assertActorReportAccess(
    existing,
    params.actorId,
    params.actorDemoWorkspaceId,
    "retry AI analysis"
  );

  if (existing.isArchived) {
    throw new WorkflowError(
      "Archived reports cannot be reanalyzed.",
      409
    );
  }

  if (
    existing.status === "recovered" ||
    existing.status === "approved" ||
    existing.status === "cancelled" ||
    existing.status === "rejected"
  ) {
    throw new WorkflowError(
      `Reports in terminal or closed status ('${existing.status}') cannot be reanalyzed or reopened for matching.`,
      409
    );
  }

  const workflowId = `wf_${crypto.randomUUID()}`;
  const deadlineAt = Date.now() + AGENT_PIPELINE_DEADLINE_MS;
  const events: AgentEventRecord[] = [];

  const intel = await runItemIntelligenceAgent({
    report: existing,
    storage,
    gemini,
    workflowId,
    forceReanalyze: true,
    deadlineAt,
  });
  events.push(intel.event);

  const matchRes = await runMatchDetectiveAgent({
    sourceReport: intel.report,
    storage,
    gemini,
    workflowId,
    recalculateExisting: true,
    deadlineAt,
  });
  events.push(matchRes.event);

  const coordEvent = await coordinateMatchesCreated({
    matches: matchRes.createdMatches,
    storage,
    workflowId,
  });
  events.push(coordEvent);

  const latestReport =
    (await storage.getReportById(intel.report.id)) ?? intel.report;

  return {
    report: latestReport,
    matches: matchRes.createdMatches,
    updatedMatches: matchRes.updatedMatches,
    events,
  };
}

export async function orchestrateInitiateClaim(params: {
  matchId: string;
  claimantId: string;
  claimantDemoWorkspaceId?: string;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{ claim: ClaimRecord; created: boolean; events: AgentEventRecord[] }> {
  const opStart = Date.now();
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const cfg = getAppConfig();
  const deadlineAt = Date.now() + AGENT_PIPELINE_DEADLINE_MS;

  const match = await storage.getMatchById(params.matchId);
  if (!match) {
    throw new WorkflowError("Match record not found.", 404);
  }

  if (match.lostUserId !== params.claimantId) {
    throw new WorkflowError(
      "Only the owner of the matched lost report may initiate this claim.",
      403
    );
  }

  if (
    match.isDemo &&
    params.claimantDemoWorkspaceId !== undefined &&
    (match.demoWorkspaceId || "") !== params.claimantDemoWorkspaceId
  ) {
    throw new WorkflowError(
      "Demo workspace isolation prevents claiming matches outside your session.",
      403
    );
  }

  if (
    match.status === "dismissed" ||
    match.status === "rejected" ||
    match.status === "cancelled" ||
    match.status === "recovered"
  ) {
    throw new WorkflowError(
      `Cannot initiate a claim on a match in '${match.status}' state.`,
      409
    );
  }

  const existingClaim = await storage.getClaimByMatchId(match.id);
  if (existingClaim) {
    return { claim: existingClaim, created: false, events: [] };
  }

  const [lostReport, foundReport] = await Promise.all([
    storage.getReportById(match.lostReportId),
    storage.getReportById(match.foundReportId),
  ]);

  if (!lostReport || !foundReport) {
    throw new WorkflowError("Related lost or found report no longer exists.", 404);
  }

  if (
    foundReport.isArchived ||
    foundReport.status === "approved" ||
    foundReport.status === "recovered" ||
    foundReport.status === "cancelled"
  ) {
    throw new WorkflowError(
      "This found item is already reserved for another approved or completed recovery.",
      409
    );
  }

  if (
    lostReport.isArchived ||
    lostReport.status === "approved" ||
    lostReport.status === "recovered" ||
    lostReport.status === "cancelled"
  ) {
    throw new WorkflowError(
      "This lost report is already closed or recovered.",
      409
    );
  }

  const workflowId = `wf_${crypto.randomUUID()}`;
  const qRes = await generateVerificationQuestionsForClaim({
    foundReport,
    matchId: match.id,
    claimantId: params.claimantId,
    storage,
    gemini,
    workflowId,
    deadlineAt,
  });

  const now = new Date().toISOString();
  const newClaim: ClaimRecord = {
    id: `claim_${match.id}`,
    matchId: match.id,
    lostReportId: lostReport.id,
    foundReportId: foundReport.id,
    claimantId: lostReport.userId,
    finderId: foundReport.userId,
    isDemo: Boolean(lostReport.isDemo || foundReport.isDemo),
    ...(match.demoWorkspaceId ? { demoWorkspaceId: match.demoWorkspaceId } : {}),
    questions: qRes.questions,
    answers: [],
    attemptCount: 0,
    maxAttempts: cfg.maxVerificationAttempts,
    evaluation: null,
    status: "verification_pending",
    decisionNote: null,
    handoverInstructions: null,
    createdAt: now,
    updatedAt: now,
  };

  let txResult: { created: boolean; claim: ClaimRecord };
  try {
    txResult = await storage.createClaimAtomic({
      claim: newClaim,
      matchId: match.id,
      lostReportId: lostReport.id,
      foundReportId: foundReport.id,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  if (!txResult.created) {
    return { claim: txResult.claim, created: false, events: [qRes.event] };
  }

  await sendNotification({
    storage,
    userId: params.claimantId,
    isDemo: newClaim.isDemo,
    demoWorkspaceId: newClaim.demoWorkspaceId,
    dedupKey: `va_${txResult.claim.id}`,
    type: "verification_available",
    title: "Verification Questions Ready",
    message: `Answer ${txResult.claim.questions.length} ownership question(s) for "${foundReport.itemName}" to submit your claim for review.`,
    linkUrl: `/verify/${match.id}`,
    relatedReportId: lostReport.id,
    relatedMatchId: match.id,
    relatedClaimId: txResult.claim.id,
  });

  const coordEvt: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    isDemo: Boolean(newClaim.isDemo),
    ...(newClaim.demoWorkspaceId
      ? { demoWorkspaceId: newClaim.demoWorkspaceId }
      : {}),
    participantIds: [newClaim.claimantId, newClaim.finderId],
    agentName: "RecoveryCoordinatorAgent",
    action: "open_verification_workflow",
    status: "completed",
    summary: `Initiated atomic claim ${txResult.claim.id} for "${foundReport.itemName}" in state "Verification Pending".`,
    relatedReportId: foundReport.id,
    relatedMatchId: match.id,
    relatedClaimId: txResult.claim.id,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(coordEvt);

  return { claim: txResult.claim, created: true, events: [qRes.event, coordEvt] };
}

export async function orchestrateSubmitVerificationAnswers(params: {
  claimId: string;
  claimantId: string;
  actorDemoWorkspaceId?: string;
  answers: VerificationAnswer[];
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{ claim: ClaimRecord; events: AgentEventRecord[] }> {
  const opStart = Date.now();
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const cfg = getAppConfig();
  const deadlineAt = Date.now() + AGENT_PIPELINE_DEADLINE_MS;

  let reservation;
  try {
    reservation = await storage.reserveVerificationAttemptAtomic({
      claimId: params.claimId,
      claimantId: params.claimantId,
      actorDemoWorkspaceId: params.actorDemoWorkspaceId,
      maxAttempts: cfg.maxVerificationAttempts,
      answers: params.answers,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  const { claim: reservedClaim, attemptNumber } = reservation;
  const [lostReport, foundReport] = await Promise.all([
    storage.getReportById(reservedClaim.lostReportId),
    storage.getReportById(reservedClaim.foundReportId),
  ]);

  if (!lostReport || !foundReport) {
    throw new WorkflowError("Underlying report records not found.", 404);
  }

  const workflowId = `wf_${crypto.randomUUID()}`;
  const evalRes = await evaluateClaimAnswersWithAgent({
    foundReport,
    lostReport,
    claimId: reservedClaim.id,
    matchId: reservedClaim.matchId,
    questions: reservedClaim.questions,
    answers: reservedClaim.answers,
    storage,
    gemini,
    workflowId,
    deadlineAt,
  });

  let updatedClaim: ClaimRecord;
  try {
    updatedClaim = await storage.finalizeVerificationEvaluationAtomic({
      claimId: reservedClaim.id,
      expectedAttemptCount: attemptNumber,
      evaluation: evalRes.evaluation,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  await sendNotification({
    storage,
    userId: foundReport.userId,
    isDemo: Boolean(updatedClaim.isDemo),
    demoWorkspaceId: updatedClaim.demoWorkspaceId,
    dedupKey: `cs_${updatedClaim.id}_att_${attemptNumber}`,
    type: "claim_submitted",
    title: "Ownership Claim Ready for Review",
    message: `A claimant completed verification questions for "${foundReport.itemName}" (AI recommendation: ${evalRes.evaluation.recommendation}). Review and confirm before handover.`,
    linkUrl: `/claims`,
    relatedReportId: foundReport.id,
    relatedMatchId: updatedClaim.matchId,
    relatedClaimId: updatedClaim.id,
  });

  const coordEvt: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    isDemo: Boolean(updatedClaim.isDemo),
    ...(updatedClaim.demoWorkspaceId
      ? { demoWorkspaceId: updatedClaim.demoWorkspaceId }
      : {}),
    participantIds: [updatedClaim.claimantId, updatedClaim.finderId],
    agentName: "RecoveryCoordinatorAgent",
    action: "escalate_claim_for_finder_review",
    status: "completed",
    summary: `Moved claim ${updatedClaim.id} to "Claim Review" (attempt ${attemptNumber}/${updatedClaim.maxAttempts}) and notified finder.`,
    relatedReportId: foundReport.id,
    relatedMatchId: updatedClaim.matchId,
    relatedClaimId: updatedClaim.id,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(coordEvt);

  return { claim: updatedClaim, events: [evalRes.event, coordEvt] };
}

export async function orchestrateClaimDecision(params: {
  claimId: string;
  actorId: string;
  actorDemoWorkspaceId?: string;
  action: "approve" | "reject" | "recover" | "cancel";
  decisionNote?: string;
  storage?: StorageAdapter;
}): Promise<{ claim: ClaimRecord; events: AgentEventRecord[] }> {
  const opStart = Date.now();
  const storage = params.storage ?? getStorage();

  let result;
  try {
    result = await storage.commitClaimDecisionAtomic({
      claimId: params.claimId,
      actorId: params.actorId,
      actorDemoWorkspaceId: params.actorDemoWorkspaceId,
      action: params.action,
      decisionNote: params.decisionNote,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  const updatedClaim = result.claim;
  const itemName = result.foundReport?.itemName || "your item";
  const workflowId = `wf_${crypto.randomUUID()}`;

  if (params.action === "approve") {
    await sendNotification({
      storage,
      userId: updatedClaim.claimantId,
      isDemo: Boolean(updatedClaim.isDemo),
      demoWorkspaceId: updatedClaim.demoWorkspaceId,
      dedupKey: `cd_${updatedClaim.id}_approved`,
      type: "claim_approved",
      title: "Claim Approved — Safe Handover Available",
      message: `Your claim for "${itemName}" was approved. Check Recovery Tracking for safe pickup instructions.`,
      linkUrl: `/claims`,
      relatedReportId: updatedClaim.lostReportId,
      relatedMatchId: updatedClaim.matchId,
      relatedClaimId: updatedClaim.id,
    });
  } else if (params.action === "reject") {
    await sendNotification({
      storage,
      userId: updatedClaim.claimantId,
      isDemo: Boolean(updatedClaim.isDemo),
      demoWorkspaceId: updatedClaim.demoWorkspaceId,
      dedupKey: `cd_${updatedClaim.id}_rejected`,
      type: "claim_rejected",
      title: "Claim Rejected",
      message: `Your claim for "${itemName}" was rejected by the finder.${
        params.decisionNote ? ` Note: ${params.decisionNote}` : ""
      }`,
      linkUrl: `/claims`,
      relatedReportId: updatedClaim.lostReportId,
      relatedMatchId: updatedClaim.matchId,
      relatedClaimId: updatedClaim.id,
    });
  } else if (params.action === "recover") {
    await sendNotification({
      storage,
      userId: updatedClaim.claimantId,
      isDemo: Boolean(updatedClaim.isDemo),
      demoWorkspaceId: updatedClaim.demoWorkspaceId,
      dedupKey: `cd_${updatedClaim.id}_recovered_claimant`,
      type: "item_recovered",
      title: "Item Marked Recovered",
      message: `"${itemName}" has been confirmed as returned and marked Recovered.`,
      linkUrl: `/claims`,
      relatedReportId: updatedClaim.lostReportId,
      relatedMatchId: updatedClaim.matchId,
      relatedClaimId: updatedClaim.id,
    });
    await sendNotification({
      storage,
      userId: updatedClaim.finderId,
      isDemo: Boolean(updatedClaim.isDemo),
      demoWorkspaceId: updatedClaim.demoWorkspaceId,
      dedupKey: `cd_${updatedClaim.id}_recovered_finder`,
      type: "item_recovered",
      title: "Recovery Completed",
      message: `Thank you! You confirmed handover of "${itemName}".`,
      linkUrl: `/claims`,
      relatedReportId: updatedClaim.foundReportId,
      relatedMatchId: updatedClaim.matchId,
      relatedClaimId: updatedClaim.id,
    });
  }

  const targetLabel =
    STATUS_LABELS[updatedClaim.status] || updatedClaim.status;
  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    isDemo: Boolean(updatedClaim.isDemo),
    ...(updatedClaim.demoWorkspaceId
      ? { demoWorkspaceId: updatedClaim.demoWorkspaceId }
      : {}),
    participantIds: [updatedClaim.claimantId, updatedClaim.finderId],
    agentName: "RecoveryCoordinatorAgent",
    action: `claim_${params.action}`,
    status: "completed",
    summary: `Transitioned claim ${updatedClaim.id} to "${targetLabel}" after human confirmation.`,
    details: {
      action: params.action,
      targetStatus: updatedClaim.status,
      reopenedLostStatus: result.reopenedLostStatus ?? null,
      reopenedFoundStatus: result.reopenedFoundStatus ?? null,
    },
    relatedReportId: updatedClaim.foundReportId,
    relatedMatchId: updatedClaim.matchId,
    relatedClaimId: updatedClaim.id,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);

  return { claim: updatedClaim, events: [event] };
}

export async function orchestrateUpdateReport(params: {
  reportId: string;
  actorId: string;
  actorDemoWorkspaceId?: string;
  action: "edit" | "withdraw" | "archive";
  patch?: Partial<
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
  imageAction?: "keep" | "remove" | "replace";
  newImage?: {
    mimeType: "image/jpeg" | "image/png" | "image/webp";
    dataBase64: string;
    sizeBytes: number;
  } | null;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{
  report: ReportRecord;
  reanalyzed: boolean;
  updatedMatches: number;
  events: AgentEventRecord[];
}> {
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
  const events: AgentEventRecord[] = [];
  const relatedMatches = await storage.listMatchesByReportId(existing.id);
  const relatedClaims: ClaimRecord[] = [];
  for (const m of relatedMatches) {
    const c = await storage.getClaimByMatchId(m.id);
    if (c) relatedClaims.push(c);
  }
  const hasActiveClaim = relatedClaims.some(
    (c) => c.status !== "rejected" && c.status !== "cancelled"
  );

  const eventMeta = {
    isDemo: Boolean(existing.isDemo),
    ...(existing.demoWorkspaceId
      ? { demoWorkspaceId: existing.demoWorkspaceId }
      : {}),
    participantIds: [existing.userId],
  };

  if (params.action === "archive") {
    const archived =
      (await storage.updateReport(existing.id, { isArchived: true })) ??
      existing;
    const evt: AgentEventRecord = {
      id: `evt_${crypto.randomUUID()}`,
      workflowId,
      ...eventMeta,
      agentName: "RecoveryCoordinatorAgent",
      action: "report_archived",
      status: "completed",
      summary: `Archived report "${existing.itemName}" while preserving audit history.`,
      relatedReportId: existing.id,
      durationMs: Date.now() - opStart,
      createdAt: new Date().toISOString(),
    };
    await storage.recordAgentEvent(evt);
    events.push(evt);
    return { report: archived, reanalyzed: false, updatedMatches: 0, events };
  }

  if (params.action === "withdraw") {
    if (existing.status === "approved" || existing.status === "recovered") {
      throw new WorkflowError(
        "Approved or recovered reports cannot be withdrawn; you can archive them instead.",
        409
      );
    }

    for (const c of relatedClaims) {
      if (c.status === "verification_pending" || c.status === "claim_review") {
        await storage.updateClaim(c.id, {
          status: "cancelled",
          decisionNote: "Parent report withdrawn by owner.",
        });
      }
    }
    for (const m of relatedMatches) {
      if (m.status !== "approved" && m.status !== "recovered") {
        await storage.updateMatch(m.id, { status: "cancelled" });
        const otherId =
          m.lostReportId === existing.id ? m.foundReportId : m.lostReportId;
        const otherReport = await storage.getReportById(otherId);
        if (
          otherReport &&
          !otherReport.isArchived &&
          otherReport.status !== "approved" &&
          otherReport.status !== "recovered" &&
          otherReport.status !== "cancelled"
        ) {
          const otherMatches = await storage.listMatchesByReportId(otherReport.id);
          const stillHasOpen = otherMatches.some(
            (om) =>
              om.id !== m.id &&
              om.status !== "cancelled" &&
              om.status !== "rejected" &&
              om.status !== "dismissed"
          );
          if (!stillHasOpen && otherReport.status !== "reported") {
            await storage.updateReport(otherReport.id, { status: "reported" });
          }
        }
      }
    }
    const withdrawn =
      (await storage.updateReport(existing.id, { status: "cancelled" })) ??
      existing;

    const evt: AgentEventRecord = {
      id: `evt_${crypto.randomUUID()}`,
      workflowId,
      ...eventMeta,
      agentName: "RecoveryCoordinatorAgent",
      action: "report_withdrawn",
      status: "completed",
      summary: `Safely withdrew report "${existing.itemName}" and cancelled open matches/claims.`,
      relatedReportId: existing.id,
      durationMs: Date.now() - opStart,
      createdAt: new Date().toISOString(),
    };
    await storage.recordAgentEvent(evt);
    events.push(evt);
    return { report: withdrawn, reanalyzed: false, updatedMatches: 0, events };
  }

  // Edit action — strictly protect terminal approved/recovered/cancelled states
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

  const patch = params.patch || {};
  if (hasActiveClaim) {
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
      (params.imageAction && params.imageAction !== "keep")
    ) {
      throw new WorkflowError(
        "Core identifying fields, sensitivity locks, or photos cannot be changed while an active claim is under verification/review.",
        409
      );
    }
  }

  let nextImageId = existing.imageId;
  let nextImageMime = existing.imageMimeType;
  let imageChanged = false;

  const explicitlySensitive =
    patch.isSensitiveDocument !== undefined
      ? patch.isSensitiveDocument
      : existing.userMarkedSensitive ?? existing.isSensitiveDocument;

  const isSensitive =
    Boolean(explicitlySensitive) ||
    (patch.category ?? existing.category) === "id_cards_documents";

  if (params.imageAction === "remove" && existing.imageId) {
    await storage.deleteImage(existing.imageId);
    nextImageId = null;
    nextImageMime = null;
    imageChanged = true;
  } else if (params.imageAction === "replace" && params.newImage) {
    const oldImageId = existing.imageId;
    const newImgId = `img_${crypto.randomUUID()}`;
    const newRecord: ImageRecord = {
      id: newImgId,
      ownerId: existing.userId,
      reportId: existing.id,
      isDemo: Boolean(existing.isDemo),
      ...(existing.demoWorkspaceId
        ? { demoWorkspaceId: existing.demoWorkspaceId }
        : {}),
      mimeType: params.newImage.mimeType,
      sizeBytes: params.newImage.sizeBytes,
      dataBase64: params.newImage.dataBase64,
      isSensitive,
      createdAt: new Date().toISOString(),
    };
    await storage.saveImage(newRecord);
    if (oldImageId) {
      await storage.deleteImage(oldImageId);
    }
    nextImageId = newImgId;
    nextImageMime = params.newImage.mimeType;
    imageChanged = true;
  } else if (nextImageId && patch.isSensitiveDocument !== undefined) {
    await storage.updateImage(nextImageId, { isSensitive });
  }

  const relevanceFieldsChanged =
    imageChanged ||
    (patch.itemName !== undefined && patch.itemName !== existing.itemName) ||
    (patch.category !== undefined && patch.category !== existing.category) ||
    (patch.description !== undefined && patch.description !== existing.description) ||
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
      imageId: nextImageId,
      imageMimeType: nextImageMime,
      isSensitiveDocument: isSensitive,
      ...(patch.isSensitiveDocument !== undefined
        ? { userMarkedSensitive: patch.isSensitiveDocument }
        : {}),
      ...(relevanceFieldsChanged ? { aiAnalysisStatus: "pending" } : {}),
    })) ?? existing;

  let current = updatedReport;
  let updatedMatchCount = 0;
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

    if (matchRes.createdMatches.length > 0) {
      const coordEvt = await coordinateMatchesCreated({
        matches: matchRes.createdMatches,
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
  const existing = await storage.getReportById(params.reportId);

  assertActorReportAccess(
    existing,
    params.actorId,
    params.actorDemoWorkspaceId,
    "delete this report"
  );

  if (existing.status === "approved" || existing.status === "recovered") {
    throw new WorkflowError(
      "Approved or recovered reports cannot be deleted to preserve recovery records; archive instead.",
      409
    );
  }

  const relatedMatches = await storage.listMatchesByReportId(existing.id);
  for (const m of relatedMatches) {
    const c = await storage.getClaimByMatchId(m.id);
    if (
      c &&
      c.status !== "rejected" &&
      c.status !== "cancelled"
    ) {
      throw new WorkflowError(
        "This report has an active claim. Withdraw or cancel the claim before deleting.",
        409
      );
    }
  }

  // Reconcile counterpart reports before deleting matches
  for (const m of relatedMatches) {
    const otherId =
      m.lostReportId === existing.id ? m.foundReportId : m.lostReportId;
    const otherReport = await storage.getReportById(otherId);
    if (
      otherReport &&
      !otherReport.isArchived &&
      otherReport.status === "potential_match"
    ) {
      const otherMatches = await storage.listMatchesByReportId(otherReport.id);
      const stillOpen = otherMatches.some(
        (om) =>
          om.id !== m.id &&
          om.status !== "dismissed" &&
          om.status !== "rejected" &&
          om.status !== "cancelled"
      );
      if (!stillOpen && isReportTransitionAllowed(otherReport.status, "reported")) {
        await storage.updateReport(otherReport.id, { status: "reported" });
      }
    }
  }

  if (existing.imageId) {
    await storage.deleteImage(existing.imageId);
  }
  if (typeof storage.deleteClaim === "function") {
    for (const m of relatedMatches) {
      const c = await storage.getClaimByMatchId(m.id);
      if (c && (c.status === "rejected" || c.status === "cancelled")) {
        await storage.deleteClaim(c.id);
      }
    }
  }
  const deletedMatches = await storage.deleteMatchesByReportId(existing.id);
  await storage.deleteNotificationsByReportId(existing.id);
  await storage.deleteReport(existing.id);

  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId: `wf_${crypto.randomUUID()}`,
    isDemo: Boolean(existing.isDemo),
    ...(existing.demoWorkspaceId
      ? { demoWorkspaceId: existing.demoWorkspaceId }
      : {}),
    participantIds: [existing.userId],
    agentName: "RecoveryCoordinatorAgent",
    action: "report_deleted",
    status: "completed",
    summary: `Deleted report "${existing.itemName}" and cleaned up ${deletedMatches} associated match record(s) and notifications while preserving audit history.`,
    relatedReportId: existing.id,
    durationMs: Date.now() - opStart,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);

  return { deletedMatches, events: [event] };
}
