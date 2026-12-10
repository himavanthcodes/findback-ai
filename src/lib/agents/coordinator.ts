import { getAppConfig } from "../config";
import { getGeminiProvider, type GeminiProvider } from "../ai/gemini";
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
  isClaimTransitionAllowed,
  isReportTransitionAllowed,
  sendNotification,
} from "./recovery-coordinator";

export interface ReportWorkflowResult {
  report: ReportRecord;
  matches: MatchRecord[];
  updatedMatches: MatchRecord[];
  events: AgentEventRecord[];
}

export async function orchestrateNewReport(params: {
  report: ReportRecord;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<ReportWorkflowResult> {
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const workflowId = `wf_${crypto.randomUUID().slice(0, 8)}`;

  // Step 1: Agent 1 — Item Intelligence
  const intel = await runItemIntelligenceAgent({
    report: params.report,
    storage,
    gemini,
    workflowId,
  });

  // Step 2: Agent 2 — Match Detective
  const detective = await runMatchDetectiveAgent({
    sourceReport: intel.report,
    storage,
    gemini,
    workflowId,
  });

  // Step 3: Agent 4 — Recovery Coordinator
  const coordinatorEvent = await coordinateMatchesCreated({
    matches: detective.createdMatches,
    storage,
    workflowId,
  });

  const latestReport =
    (await storage.getReportById(intel.report.id)) ?? intel.report;

  return {
    report: latestReport,
    matches: detective.createdMatches,
    updatedMatches: detective.updatedMatches,
    events: [intel.event, detective.event, coordinatorEvent],
  };
}

export async function orchestrateRetryAnalysis(params: {
  reportId: string;
  actorId: string;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<ReportWorkflowResult> {
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const report = await storage.getReportById(params.reportId);

  if (!report) {
    throw new WorkflowError("Report not found.", 404);
  }
  if (report.userId !== params.actorId) {
    throw new WorkflowError(
      "You are not authorized to re-analyze another user's report.",
      403
    );
  }

  const workflowId = `wf_${crypto.randomUUID().slice(0, 8)}`;
  const intel = await runItemIntelligenceAgent({
    report,
    storage,
    gemini,
    workflowId,
    forceReanalyze: true,
  });

  const detective = await runMatchDetectiveAgent({
    sourceReport: intel.report,
    storage,
    gemini,
    workflowId,
    recalculateExisting: true,
  });

  const coordinatorEvent = await coordinateMatchesCreated({
    matches: detective.createdMatches,
    storage,
    workflowId,
  });

  const latestReport =
    (await storage.getReportById(report.id)) ?? intel.report;

  return {
    report: latestReport,
    matches: detective.createdMatches,
    updatedMatches: detective.updatedMatches,
    events: [intel.event, detective.event, coordinatorEvent],
  };
}

export async function orchestrateInitiateClaim(params: {
  matchId: string;
  claimantId: string;
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{ claim: ClaimRecord }> {
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();
  const cfg = getAppConfig();

  const match = await storage.getMatchById(params.matchId);
  if (!match) {
    throw new WorkflowError("Match record not found.", 404);
  }
  if (match.lostUserId !== params.claimantId) {
    throw new WorkflowError(
      "Only the owner of the matched lost report can initiate verification.",
      403
    );
  }
  if (match.status === "recovered" || match.status === "dismissed") {
    throw new WorkflowError(
      "This match is no longer open for new claims.",
      409
    );
  }

  const existingClaim = await storage.getClaimByMatchId(match.id);
  if (existingClaim) {
    return { claim: existingClaim };
  }

  const [lostReport, foundReport] = await Promise.all([
    storage.getReportById(match.lostReportId),
    storage.getReportById(match.foundReportId),
  ]);
  if (!lostReport || !foundReport) {
    throw new WorkflowError("Associated reports could not be found.", 404);
  }
  if (foundReport.status === "recovered") {
    throw new WorkflowError("This found item has already been recovered.", 409);
  }

  const workflowId = `wf_${crypto.randomUUID().slice(0, 8)}`;
  const { questions } = await generateVerificationQuestionsForClaim({
    foundReport,
    matchId: match.id,
    storage,
    gemini,
    workflowId,
  });

  const now = new Date().toISOString();
  const claim: ClaimRecord = {
    id: `claim_${crypto.randomUUID()}`,
    matchId: match.id,
    lostReportId: lostReport.id,
    foundReportId: foundReport.id,
    claimantId: match.lostUserId,
    finderId: match.foundUserId,
    questions,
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
  await storage.createClaim(claim);

  await storage.updateMatch(match.id, { status: "verification_pending" });
  if (isReportTransitionAllowed(lostReport.status, "verification_pending")) {
    await storage.updateReport(lostReport.id, {
      status: "verification_pending",
    });
  }
  if (isReportTransitionAllowed(foundReport.status, "verification_pending")) {
    await storage.updateReport(foundReport.id, {
      status: "verification_pending",
    });
  }

  await sendNotification({
    storage,
    userId: match.lostUserId,
    type: "verification_available",
    title: "Ownership Verification Ready",
    message: `Answer ${questions.length} verification questions for "${foundReport.itemName}" to submit your claim.`,
    linkUrl: `/verify/${match.id}`,
    relatedReportId: lostReport.id,
    relatedMatchId: match.id,
    relatedClaimId: claim.id,
  });

  await storage.recordAgentEvent({
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    agentName: "RecoveryCoordinatorAgent",
    action: "initiate_verification_claim",
    status: "completed",
    summary: `Initialized verification claim (${claim.id}) and transitioned reports to Verification Pending.`,
    relatedReportId: foundReport.id,
    relatedMatchId: match.id,
    relatedClaimId: claim.id,
    durationMs: 5,
    createdAt: new Date().toISOString(),
  });

  return { claim };
}

export async function orchestrateSubmitVerificationAnswers(params: {
  claimId: string;
  claimantId: string;
  answers: VerificationAnswer[];
  storage?: StorageAdapter;
  gemini?: GeminiProvider;
}): Promise<{ claim: ClaimRecord }> {
  const storage = params.storage ?? getStorage();
  const gemini = params.gemini ?? getGeminiProvider();

  const claim = await storage.getClaimById(params.claimId);
  if (!claim) {
    throw new WorkflowError("Claim not found.", 404);
  }
  if (claim.claimantId !== params.claimantId) {
    throw new WorkflowError(
      "You are not authorized to submit answers for this claim.",
      403
    );
  }
  if (
    claim.status === "recovered" ||
    claim.status === "approved" ||
    claim.status === "cancelled" ||
    claim.status === "rejected"
  ) {
    throw new WorkflowError(
      `Claim is in "${claim.status}" state and cannot accept new verification attempts.`,
      409
    );
  }
  if (claim.attemptCount >= claim.maxAttempts) {
    throw new WorkflowError(
      `Maximum verification attempts (${claim.maxAttempts}) reached. Please contact campus staff or the finder for manual review.`,
      429
    );
  }

  const [foundReport, lostReport] = await Promise.all([
    storage.getReportById(claim.foundReportId),
    storage.getReportById(claim.lostReportId),
  ]);
  if (!foundReport || !lostReport) {
    throw new WorkflowError("Associated reports could not be found.", 404);
  }

  const workflowId = `wf_${crypto.randomUUID().slice(0, 8)}`;
  const { evaluation } = await evaluateClaimAnswersWithAgent({
    foundReport,
    lostReport,
    claimId: claim.id,
    matchId: claim.matchId,
    questions: claim.questions,
    answers: params.answers,
    storage,
    gemini,
    workflowId,
  });

  const nextAttemptCount = claim.attemptCount + 1;
  // Never auto-approve item handover! Always move to claim_review for finder/admin confirmation.
  const updatedClaim =
    (await storage.updateClaim(claim.id, {
      answers: params.answers,
      attemptCount: nextAttemptCount,
      evaluation,
      status: "claim_review",
    })) ?? claim;

  await storage.updateMatch(claim.matchId, { status: "claim_review" });
  if (isReportTransitionAllowed(lostReport.status, "claim_review")) {
    await storage.updateReport(lostReport.id, { status: "claim_review" });
  }
  if (isReportTransitionAllowed(foundReport.status, "claim_review")) {
    await storage.updateReport(foundReport.id, { status: "claim_review" });
  }

  await sendNotification({
    storage,
    userId: claim.finderId,
    type: "claim_submitted",
    title: "Claim Submitted for Review",
    message: `A claimant completed verification for "${foundReport.itemName}" (AI recommendation: ${evaluation.recommendation.replace(
      "_",
      " "
    )}). Review and approve or reject.`,
    linkUrl: `/claims`,
    relatedReportId: foundReport.id,
    relatedMatchId: claim.matchId,
    relatedClaimId: claim.id,
  });

  await storage.recordAgentEvent({
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    agentName: "RecoveryCoordinatorAgent",
    action: "escalate_claim_for_review",
    status: "completed",
    summary: `Recorded attempt #${nextAttemptCount} for claim ${claim.id}, moved status to Claim Review, and notified finder for human confirmation.`,
    relatedReportId: foundReport.id,
    relatedMatchId: claim.matchId,
    relatedClaimId: claim.id,
    durationMs: 4,
    createdAt: new Date().toISOString(),
  });

  return { claim: updatedClaim };
}

export async function orchestrateClaimDecision(params: {
  claimId: string;
  actorId: string;
  action: "approve" | "reject" | "recover" | "cancel";
  decisionNote?: string;
  storage?: StorageAdapter;
}): Promise<{ claim: ClaimRecord }> {
  const storage = params.storage ?? getStorage();
  const claim = await storage.getClaimById(params.claimId);
  if (!claim) {
    throw new WorkflowError("Claim not found.", 404);
  }

  const isFinder = claim.finderId === params.actorId;
  const isClaimant = claim.claimantId === params.actorId;

  if (!isFinder && !isClaimant) {
    throw new WorkflowError(
      "You are not authorized to modify this claim.",
      403
    );
  }

  if (
    (params.action === "approve" ||
      params.action === "reject" ||
      params.action === "recover") &&
    !isFinder
  ) {
    throw new WorkflowError(
      "Only the finder or custodian of the found item can approve, reject, or confirm recovery.",
      403
    );
  }

  const [foundReport, lostReport] = await Promise.all([
    storage.getReportById(claim.foundReportId),
    storage.getReportById(claim.lostReportId),
  ]);
  if (!foundReport || !lostReport) {
    throw new WorkflowError("Associated reports not found.", 404);
  }

  const targetStatusMap = {
    approve: "approved",
    reject: "rejected",
    recover: "recovered",
    cancel: "cancelled",
  } as const;
  const targetStatus = targetStatusMap[params.action];

  if (!isClaimTransitionAllowed(claim.status, targetStatus)) {
    throw new WorkflowError(
      `Invalid transition from "${claim.status}" to "${targetStatus}".`,
      409
    );
  }

  if (
    params.action === "recover" &&
    (foundReport.status === "recovered" || lostReport.status === "recovered")
  ) {
    throw new WorkflowError(
      "Duplicate recovery prevented: item is already marked as recovered.",
      409
    );
  }

  const updatedClaim =
    (await storage.updateClaim(claim.id, {
      status: targetStatus,
      decisionNote: params.decisionNote ?? claim.decisionNote,
      handoverInstructions:
        params.action === "approve" || params.action === "recover"
          ? foundReport.handoverInstructions
          : claim.handoverInstructions,
    })) ?? claim;

  await storage.updateMatch(claim.matchId, { status: targetStatus });
  if (isReportTransitionAllowed(lostReport.status, targetStatus)) {
    await storage.updateReport(lostReport.id, { status: targetStatus });
  }
  if (isReportTransitionAllowed(foundReport.status, targetStatus)) {
    await storage.updateReport(foundReport.id, { status: targetStatus });
  }

  const workflowId = `wf_${crypto.randomUUID().slice(0, 8)}`;

  if (params.action === "approve") {
    await sendNotification({
      storage,
      userId: claim.claimantId,
      type: "claim_approved",
      title: "Claim Approved — Handover Instructions Ready",
      message: `Your claim for "${foundReport.itemName}" was approved. Follow the safe handover instructions in Recovery Tracking.`,
      linkUrl: `/claims`,
      relatedReportId: lostReport.id,
      relatedMatchId: claim.matchId,
      relatedClaimId: claim.id,
    });
  } else if (params.action === "reject") {
    await sendNotification({
      storage,
      userId: claim.claimantId,
      type: "claim_rejected",
      title: "Claim Not Approved",
      message: `Your claim for "${foundReport.itemName}" was rejected.${
        params.decisionNote ? ` Note: ${params.decisionNote}` : ""
      }`,
      linkUrl: `/claims`,
      relatedReportId: lostReport.id,
      relatedMatchId: claim.matchId,
      relatedClaimId: claim.id,
    });
  } else if (params.action === "recover") {
    await Promise.all([
      sendNotification({
        storage,
        userId: claim.claimantId,
        type: "item_recovered",
        title: "Item Marked Recovered",
        message: `"${foundReport.itemName}" has been confirmed as returned to its owner.`,
        linkUrl: `/claims`,
        relatedReportId: lostReport.id,
        relatedMatchId: claim.matchId,
        relatedClaimId: claim.id,
      }),
      sendNotification({
        storage,
        userId: claim.finderId,
        type: "item_recovered",
        title: "Recovery Completed",
        message: `Thank you! "${foundReport.itemName}" has been marked as recovered.`,
        linkUrl: `/claims`,
        relatedReportId: foundReport.id,
        relatedMatchId: claim.matchId,
        relatedClaimId: claim.id,
      }),
    ]);
  }

  await storage.recordAgentEvent({
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    agentName: "RecoveryCoordinatorAgent",
    action: `claim_${params.action}`,
    status: "completed",
    summary: `Claim ${claim.id} transitioned to "${targetStatus}" by authorized ${
      isFinder ? "finder" : "claimant"
    }.`,
    relatedReportId: foundReport.id,
    relatedMatchId: claim.matchId,
    relatedClaimId: claim.id,
    durationMs: 5,
    createdAt: new Date().toISOString(),
  });

  return { claim: updatedClaim };
}

export class WorkflowError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}
