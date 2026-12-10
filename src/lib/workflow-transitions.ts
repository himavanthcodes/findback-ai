import type {
  ClaimRecord,
  ClaimStatus,
  RecoveryStatus,
  VerificationAnswer,
} from "./types";

export class WorkflowTransactionError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "WorkflowTransactionError";
    this.statusCode = statusCode;
  }
}

export const TERMINAL_REPORT_STATUSES = new Set<RecoveryStatus>([
  "approved",
  "recovered",
  "cancelled",
]);

export const ALLOWED_REPORT_TRANSITIONS: Record<RecoveryStatus, RecoveryStatus[]> = {
  reported: ["reported", "potential_match", "cancelled"],
  potential_match: [
    "reported",
    "potential_match",
    "verification_pending",
    "rejected",
    "cancelled",
  ],
  verification_pending: [
    "reported",
    "potential_match",
    "verification_pending",
    "claim_review",
    "rejected",
    "cancelled",
  ],
  claim_review: [
    "reported",
    "potential_match",
    "claim_review",
    "approved",
    "rejected",
    "cancelled",
  ],
  approved: ["recovered", "rejected", "cancelled"],
  recovered: [], // Terminal state — prevents duplicate recovery
  rejected: ["reported", "potential_match"],
  cancelled: [],
};

export const ALLOWED_CLAIM_TRANSITIONS: Record<ClaimStatus, ClaimStatus[]> = {
  verification_pending: ["verification_pending", "claim_review", "cancelled"],
  claim_review: ["claim_review", "approved", "rejected", "cancelled"],
  approved: ["recovered", "rejected", "cancelled"],
  recovered: [],
  rejected: [],
  cancelled: [],
};

export function isReportTransitionAllowed(
  from: RecoveryStatus,
  to: RecoveryStatus
): boolean {
  return ALLOWED_REPORT_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isClaimTransitionAllowed(
  from: ClaimStatus,
  to: ClaimStatus
): boolean {
  return ALLOWED_CLAIM_TRANSITIONS[from]?.includes(to) ?? false;
}

export function validateSubmittedVerificationAnswers(
  claim: ClaimRecord,
  answers: VerificationAnswer[]
): VerificationAnswer[] {
  const questionMap = new Map(claim.questions.map((q) => [q.id, q]));
  if (questionMap.size === 0) {
    throw new WorkflowTransactionError(
      "This claim does not have valid verification questions.",
      400
    );
  }

  if (answers.length !== questionMap.size) {
    throw new WorkflowTransactionError(
      `Expected answers for all ${questionMap.size} verification question(s).`,
      400
    );
  }

  const seenIds = new Set<string>();
  const normalized: VerificationAnswer[] = [];

  for (const entry of answers) {
    const qId = entry.questionId.trim();
    if (!questionMap.has(qId)) {
      throw new WorkflowTransactionError(
        `Unknown verification question ID: ${qId}`,
        400
      );
    }
    if (seenIds.has(qId)) {
      throw new WorkflowTransactionError(
        `Duplicate answer submitted for question ID: ${qId}`,
        400
      );
    }
    seenIds.add(qId);
    const trimmedAnswer = entry.answer.trim();
    if (!trimmedAnswer) {
      throw new WorkflowTransactionError(
        "Every verification question requires a non-empty answer.",
        400
      );
    }
    normalized.push({ questionId: qId, answer: trimmedAnswer });
  }

  if (seenIds.size !== questionMap.size) {
    throw new WorkflowTransactionError(
      "One or more required verification questions are unanswered.",
      400
    );
  }

  return normalized;
}
