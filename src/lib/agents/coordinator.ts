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
  MatchRecord,
  ReportRecord,
  VerificationAnswer,
} from "../types";
import { runItemIntelligenceAgent } from "./item-intelligence";
import { runMatchDetectiveAgent } from "./match-detective";
import {
  evaluateClaimAnswersWithAgent,
  generateVerificationQuestionsForClaim,
} from "./ownership-verification";
import {
  coordinateMatchesCreated,
  sendNotification,
} from "./recovery-coordinator";
import {
  assertActorReportAccess,
  orchestrateDeleteReport,
  orchestrateUpdateReport,
  rethrowWorkflowError,
  WorkflowError,
} from "./report-lifecycle";

export { orchestrateDeleteReport, orchestrateUpdateReport, WorkflowError };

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
    reactivatedMatches: matchRes.reactivatedMatches,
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
    reactivatedMatches: matchRes.reactivatedMatches,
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

  let finalizeResult;
  try {
    finalizeResult = await storage.finalizeVerificationEvaluationAtomic({
      claimId: reservedClaim.id,
      expectedAttemptCount: attemptNumber,
      evaluation: evalRes.evaluation,
    });
  } catch (err) {
    rethrowWorkflowError(err);
  }

  const updatedClaim = finalizeResult.claim;
  if (!finalizeResult.applied) {
    const skippedEvt: AgentEventRecord = {
      id: `evt_${crypto.randomUUID()}`,
      workflowId,
      isDemo: Boolean(updatedClaim.isDemo),
      ...(updatedClaim.demoWorkspaceId
        ? { demoWorkspaceId: updatedClaim.demoWorkspaceId }
        : {}),
      participantIds: [updatedClaim.claimantId, updatedClaim.finderId],
      agentName: "RecoveryCoordinatorAgent",
      action: "discard_stale_verification_evaluation",
      status: "skipped",
      summary: `Discarded stale evaluation for attempt #${attemptNumber} on claim ${updatedClaim.id} because a newer attempt or terminal decision already occurred.`,
      relatedReportId: foundReport.id,
      relatedMatchId: updatedClaim.matchId,
      relatedClaimId: updatedClaim.id,
      durationMs: Date.now() - opStart,
      createdAt: new Date().toISOString(),
    };
    await storage.recordAgentEvent(skippedEvt);
    return { claim: updatedClaim, events: [evalRes.event, skippedEvt] };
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
