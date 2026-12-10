import type {
  ClaimRecord,
  MatchRecord,
  NotificationRecord,
  RecoveryStatus,
  ReportRecord,
  VerificationAnswer,
  VerificationEvaluation,
} from "../types";
import {
  isClaimTransitionAllowed,
  isReportTransitionAllowed,
  TERMINAL_REPORT_STATUSES,
  validateSubmittedVerificationAnswers,
  WorkflowTransactionError,
} from "../workflow-transitions";

/**
 * Pure domain transaction state transitions shared cleanly between LocalJsonStorageAdapter
 * and FirestoreStorageAdapter so business invariants cannot diverge across backends.
 */

export function assertReportOwnershipAndWorkspace(
  report: ReportRecord | null,
  actorId: string,
  actorDemoWorkspaceId: string | undefined,
  verb: string
): asserts report is ReportRecord {
  if (!report) {
    throw new WorkflowTransactionError("Report not found.", 404);
  }
  if (report.userId !== actorId) {
    throw new WorkflowTransactionError(
      `Only the report owner can ${verb} this report.`,
      403
    );
  }
  if (
    report.isDemo &&
    actorDemoWorkspaceId !== undefined &&
    (report.demoWorkspaceId || "") !== actorDemoWorkspaceId
  ) {
    throw new WorkflowTransactionError(
      `Demo workspace isolation prevents ${verb}ing this report.`,
      403
    );
  }
}

export function prepareClaimCreation(params: {
  claim: ClaimRecord;
  foundReport: ReportRecord | null;
  lostReport: ReportRecord | null;
  match: MatchRecord | null;
  existingFoundClaims: ClaimRecord[];
}): {
  updatedMatch: MatchRecord;
  updatedLostReport: ReportRecord | null;
  updatedFoundReport: ReportRecord | null;
} {
  const { claim, foundReport, lostReport, match, existingFoundClaims } = params;
  if (!foundReport || !lostReport || !match) {
    throw new WorkflowTransactionError("Match or related reports missing.", 404);
  }
  if (
    foundReport.isArchived ||
    TERMINAL_REPORT_STATUSES.has(foundReport.status) ||
    lostReport.isArchived ||
    TERMINAL_REPORT_STATUSES.has(lostReport.status)
  ) {
    throw new WorkflowTransactionError(
      "This item already has an approved or closed claim and cannot accept new claims.",
      409
    );
  }
  if (
    existingFoundClaims.some(
      (c) => c.status === "approved" || c.status === "recovered"
    )
  ) {
    throw new WorkflowTransactionError(
      "This item already has an approved or recovered claim.",
      409
    );
  }

  return {
    updatedMatch: {
      ...match,
      status: "verification_pending",
      updatedAt: claim.createdAt,
    },
    updatedLostReport: isReportTransitionAllowed(
      lostReport.status,
      "verification_pending"
    )
      ? {
          ...lostReport,
          status: "verification_pending",
          updatedAt: claim.createdAt,
        }
      : null,
    updatedFoundReport: isReportTransitionAllowed(
      foundReport.status,
      "verification_pending"
    )
      ? {
          ...foundReport,
          status: "verification_pending",
          updatedAt: claim.createdAt,
        }
      : null,
  };
}

export function prepareVerificationReservation(params: {
  claim: ClaimRecord | null;
  claimantId: string;
  actorDemoWorkspaceId?: string;
  maxAttempts: number;
  answers: VerificationAnswer[];
}): { updatedClaim: ClaimRecord; attemptNumber: number } {
  const { claim, claimantId, actorDemoWorkspaceId, maxAttempts, answers } = params;
  if (!claim) {
    throw new WorkflowTransactionError("Claim record not found.", 404);
  }
  if (claim.claimantId !== claimantId) {
    throw new WorkflowTransactionError(
      "Only the claimant may submit verification answers.",
      403
    );
  }
  if (
    claim.isDemo &&
    (claim.demoWorkspaceId || "") !== (actorDemoWorkspaceId || "")
  ) {
    throw new WorkflowTransactionError(
      "Demo workspace isolation prevents accessing this claim.",
      403
    );
  }
  if (claim.status !== "verification_pending" && claim.status !== "claim_review") {
    throw new WorkflowTransactionError(
      `Verification is no longer open for claims in '${claim.status}' status.`,
      409
    );
  }
  const effectiveMax = Math.min(claim.maxAttempts, maxAttempts);
  if (claim.attemptCount >= effectiveMax) {
    throw new WorkflowTransactionError(
      `Maximum verification attempts (${effectiveMax}) reached for this claim.`,
      400
    );
  }

  const validatedAnswers = validateSubmittedVerificationAnswers(claim, answers);
  const attemptNumber = claim.attemptCount + 1;
  return {
    attemptNumber,
    updatedClaim: {
      ...claim,
      answers: validatedAnswers,
      attemptCount: attemptNumber,
      updatedAt: new Date().toISOString(),
    },
  };
}

export function prepareVerificationFinalization(params: {
  claim: ClaimRecord | null;
  expectedAttemptCount: number;
  evaluation: VerificationEvaluation;
}): { applied: boolean; updatedClaim: ClaimRecord } {
  const { claim, expectedAttemptCount, evaluation } = params;
  if (!claim) {
    throw new WorkflowTransactionError("Claim record not found.", 404);
  }
  if (
    claim.attemptCount !== expectedAttemptCount ||
    (claim.status !== "verification_pending" && claim.status !== "claim_review")
  ) {
    return { applied: false, updatedClaim: claim };
  }

  return {
    applied: true,
    updatedClaim: {
      ...claim,
      evaluation,
      status: "claim_review",
      updatedAt: new Date().toISOString(),
    },
  };
}

export function prepareClaimDecisionAuthorization(params: {
  claim: ClaimRecord | null;
  actorId: string;
  actorDemoWorkspaceId?: string;
  action: "approve" | "reject" | "recover" | "cancel";
  foundReport: ReportRecord | null;
  lostReport: ReportRecord | null;
  competingClaims: ClaimRecord[];
}): {
  claim: ClaimRecord;
  targetStatus: "approved" | "rejected" | "recovered" | "cancelled";
} {
  const {
    claim,
    actorId,
    actorDemoWorkspaceId,
    action,
    foundReport,
    lostReport,
    competingClaims,
  } = params;
  if (!claim) {
    throw new WorkflowTransactionError("Claim record not found.", 404);
  }
  if (
    claim.isDemo &&
    (claim.demoWorkspaceId || "") !== (actorDemoWorkspaceId || "")
  ) {
    throw new WorkflowTransactionError(
      "Demo workspace isolation prevents acting on this claim.",
      403
    );
  }

  if (action === "cancel") {
    if (actorId !== claim.claimantId && actorId !== claim.finderId) {
      throw new WorkflowTransactionError(
        "Only claim participants can cancel a claim.",
        403
      );
    }
  } else if (actorId !== claim.finderId) {
    throw new WorkflowTransactionError(
      "Only the item finder may approve, reject, or confirm final recovery.",
      403
    );
  }

  const targetStatus =
    action === "approve"
      ? "approved"
      : action === "reject"
        ? "rejected"
        : action === "recover"
          ? "recovered"
          : "cancelled";

  if (!isClaimTransitionAllowed(claim.status, targetStatus)) {
    throw new WorkflowTransactionError(
      `Cannot transition claim from '${claim.status}' to '${targetStatus}'.`,
      409
    );
  }

  if (action === "approve") {
    if (
      foundReport &&
      (foundReport.status === "approved" || foundReport.status === "recovered")
    ) {
      throw new WorkflowTransactionError(
        "Another claim for this found item has already been approved or recovered.",
        409
      );
    }
    if (
      lostReport &&
      (lostReport.status === "approved" || lostReport.status === "recovered")
    ) {
      throw new WorkflowTransactionError(
        "This lost report already has an approved or recovered claim.",
        409
      );
    }
    const competing = competingClaims.find(
      (other) =>
        other.id !== claim.id &&
        (other.status === "approved" || other.status === "recovered")
    );
    if (competing) {
      throw new WorkflowTransactionError(
        "Another claimant already holds an approved claim for this item.",
        409
      );
    }
  }

  return { claim, targetStatus };
}

export function resolveReopenedReportStatus(
  report: ReportRecord,
  matches: MatchRecord[],
  excludedMatchIds: Set<string>
): RecoveryStatus | null {
  if (report.isArchived || report.status === "recovered") {
    return null;
  }
  const hasOpenMatch = matches.some(
    (m) =>
      !excludedMatchIds.has(m.id) &&
      m.status !== "rejected" &&
      m.status !== "cancelled" &&
      m.status !== "dismissed"
  );
  return hasOpenMatch ? "potential_match" : "reported";
}

export function matchesNotificationCohort(
  notification: NotificationRecord,
  userId: string,
  isDemo?: boolean,
  demoWorkspaceId?: string
): boolean {
  if (notification.userId !== userId) return false;
  if (isDemo === true) {
    return (notification.demoWorkspaceId || "") === (demoWorkspaceId || "");
  }
  if (isDemo === false) {
    return !notification.isDemo;
  }
  return true;
}

export function computeClaimDecisionUpdates(params: {
  claim: ClaimRecord;
  targetStatus: "approved" | "rejected" | "recovered" | "cancelled";
  decisionNote?: string;
  match: MatchRecord | null;
  lostReport: ReportRecord | null;
  foundReport: ReportRecord | null;
  lostMatches: MatchRecord[];
  foundMatches: MatchRecord[];
  now?: string;
}): {
  updatedClaim: ClaimRecord;
  updatedMatch: MatchRecord | null;
  updatedLostReport: ReportRecord | null;
  updatedFoundReport: ReportRecord | null;
  lostReportChanged: boolean;
  foundReportChanged: boolean;
  reopenedLostStatus?: RecoveryStatus;
  reopenedFoundStatus?: RecoveryStatus;
} {
  const {
    claim,
    targetStatus,
    decisionNote,
    match,
    lostReport,
    foundReport,
    lostMatches,
    foundMatches,
  } = params;
  const now = params.now ?? new Date().toISOString();
  const handoverInstructions =
    targetStatus === "approved" || targetStatus === "recovered"
      ? foundReport?.handoverInstructions || claim.handoverInstructions
      : null;

  const updatedClaim: ClaimRecord = {
    ...claim,
    status: targetStatus,
    decisionNote: decisionNote ?? claim.decisionNote,
    handoverInstructions,
    updatedAt: now,
  };

  const updatedMatch: MatchRecord | null = match
    ? { ...match, status: targetStatus, updatedAt: now }
    : null;

  let updatedLostReport = lostReport;
  let updatedFoundReport = foundReport;
  let lostReportChanged = false;
  let foundReportChanged = false;
  let reopenedLostStatus: RecoveryStatus | undefined;
  let reopenedFoundStatus: RecoveryStatus | undefined;

  if (targetStatus === "approved" || targetStatus === "recovered") {
    if (lostReport && isReportTransitionAllowed(lostReport.status, targetStatus)) {
      updatedLostReport = { ...lostReport, status: targetStatus, updatedAt: now };
      lostReportChanged = true;
    }
    if (foundReport && isReportTransitionAllowed(foundReport.status, targetStatus)) {
      updatedFoundReport = { ...foundReport, status: targetStatus, updatedAt: now };
      foundReportChanged = true;
    }
  } else {
    const excluded = new Set([claim.matchId]);
    if (lostReport) {
      const next = resolveReopenedReportStatus(lostReport, lostMatches, excluded);
      if (next) {
        reopenedLostStatus = next;
        updatedLostReport = { ...lostReport, status: next, updatedAt: now };
        lostReportChanged = true;
      }
    }
    if (foundReport) {
      const next = resolveReopenedReportStatus(foundReport, foundMatches, excluded);
      if (next) {
        reopenedFoundStatus = next;
        updatedFoundReport = { ...foundReport, status: next, updatedAt: now };
        foundReportChanged = true;
      }
    }
  }

  return {
    updatedClaim,
    updatedMatch,
    updatedLostReport,
    updatedFoundReport,
    lostReportChanged,
    foundReportChanged,
    reopenedLostStatus,
    reopenedFoundStatus,
  };
}
