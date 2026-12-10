import {
  evaluateVerificationDeterministically,
  generateDeterministicQuestions,
} from "../ai/deterministic";
import type { GeminiProvider } from "../ai/gemini";
import type { StorageAdapter } from "../storage/types";
import type {
  AgentEventRecord,
  ReportRecord,
  VerificationAnswer,
  VerificationEvaluation,
  VerificationQuestion,
} from "../types";

/**
 * Agent 3 — Ownership Verification Agent
 * Generates non-leaking verification questions from private found-item evidence,
 * evaluates claimant responses securely on the server, and escalates to human review.
 */
export async function generateVerificationQuestionsForClaim(params: {
  foundReport: ReportRecord;
  matchId: string;
  claimantId?: string;
  storage: StorageAdapter;
  gemini: GeminiProvider;
  workflowId: string;
  deadlineAt?: number;
}): Promise<{ questions: VerificationQuestion[]; event: AgentEventRecord }> {
  const start = Date.now();
  const {
    foundReport,
    matchId,
    claimantId,
    storage,
    gemini,
    workflowId,
    deadlineAt,
  } = params;

  const eventMeta = {
    isDemo: Boolean(foundReport.isDemo),
    ...(foundReport.demoWorkspaceId
      ? { demoWorkspaceId: foundReport.demoWorkspaceId }
      : {}),
    participantIds: claimantId
      ? [foundReport.userId, claimantId]
      : [foundReport.userId],
  };

  if (gemini.isConfigured()) {
    try {
      const { questions, meta } =
        await gemini.generateVerificationQuestions(foundReport, deadlineAt);
      const event: AgentEventRecord = {
        id: `evt_${crypto.randomUUID()}`,
        workflowId,
        ...eventMeta,
        agentName: "OwnershipVerificationAgent",
        action: "generate_verification_questions",
        status: "completed",
        summary: `Generated ${questions.length} verification questions for "${foundReport.itemName}" using ${meta.modelUsed} without exposing private evidence.`,
        details: { modelUsed: meta.modelUsed, questionCount: questions.length },
        relatedReportId: foundReport.id,
        relatedMatchId: matchId,
        durationMs: Date.now() - start,
        createdAt: new Date().toISOString(),
      };
      await storage.recordAgentEvent(event);
      return { questions, event };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "Gemini question generation failed";
      const questions = generateDeterministicQuestions(foundReport);
      const event: AgentEventRecord = {
        id: `evt_${crypto.randomUUID()}`,
        workflowId,
        ...eventMeta,
        agentName: "OwnershipVerificationAgent",
        action: "generate_verification_questions_fallback",
        status: "degraded",
        summary: `Generated ${questions.length} structured fallback questions (${reason}).`,
        relatedReportId: foundReport.id,
        relatedMatchId: matchId,
        durationMs: Date.now() - start,
        createdAt: new Date().toISOString(),
      };
      await storage.recordAgentEvent(event);
      return { questions, event };
    }
  }

  const questions = generateDeterministicQuestions(foundReport);
  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...eventMeta,
    agentName: "OwnershipVerificationAgent",
    action: "generate_verification_questions_deterministic",
    status: "degraded",
    summary: `Generated ${questions.length} deterministic verification questions (Gemini not configured).`,
    relatedReportId: foundReport.id,
    relatedMatchId: matchId,
    durationMs: Date.now() - start,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);
  return { questions, event };
}

export async function evaluateClaimAnswersWithAgent(params: {
  foundReport: ReportRecord;
  lostReport: ReportRecord;
  claimId: string;
  matchId: string;
  questions: VerificationQuestion[];
  answers: VerificationAnswer[];
  storage: StorageAdapter;
  gemini: GeminiProvider;
  workflowId: string;
  deadlineAt?: number;
}): Promise<{ evaluation: VerificationEvaluation; event: AgentEventRecord }> {
  const start = Date.now();
  const {
    foundReport,
    lostReport,
    claimId,
    matchId,
    questions,
    answers,
    storage,
    gemini,
    workflowId,
    deadlineAt,
  } = params;

  const eventMeta = {
    isDemo: Boolean(foundReport.isDemo || lostReport.isDemo),
    ...(foundReport.demoWorkspaceId
      ? { demoWorkspaceId: foundReport.demoWorkspaceId }
      : {}),
    participantIds: [foundReport.userId, lostReport.userId],
  };

  if (gemini.isConfigured()) {
    try {
      const { evaluation, meta } = await gemini.evaluateVerificationAnswers({
        foundReport,
        questions,
        answers,
        deadlineAt,
      });

      const event: AgentEventRecord = {
        id: `evt_${crypto.randomUUID()}`,
        workflowId,
        ...eventMeta,
        agentName: "OwnershipVerificationAgent",
        action: "evaluate_verification_answers",
        status: "completed",
        summary: `Evaluated claimant answers via ${meta.modelUsed}: recommendation="${evaluation.recommendation}" (${evaluation.confidenceBand} confidence). Escalated for finder review.`,
        details: {
          modelUsed: meta.modelUsed,
          recommendation: evaluation.recommendation,
          confidenceBand: evaluation.confidenceBand,
          matchRatio: evaluation.matchRatio,
        },
        relatedReportId: foundReport.id,
        relatedMatchId: matchId,
        relatedClaimId: claimId,
        durationMs: Date.now() - start,
        createdAt: new Date().toISOString(),
      };
      await storage.recordAgentEvent(event);
      return { evaluation, event };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : "Gemini evaluation failed";
      const evaluation = evaluateVerificationDeterministically(
        foundReport,
        lostReport,
        answers
      );
      const event: AgentEventRecord = {
        id: `evt_${crypto.randomUUID()}`,
        workflowId,
        ...eventMeta,
        agentName: "OwnershipVerificationAgent",
        action: "evaluate_verification_answers_fallback",
        status: "degraded",
        summary: `Fallback verification evaluation completed (${reason}): recommendation="${evaluation.recommendation}". Escalated for finder review.`,
        relatedReportId: foundReport.id,
        relatedMatchId: matchId,
        relatedClaimId: claimId,
        durationMs: Date.now() - start,
        createdAt: new Date().toISOString(),
      };
      await storage.recordAgentEvent(event);
      return { evaluation, event };
    }
  }

  const evaluation = evaluateVerificationDeterministically(
    foundReport,
    lostReport,
    answers
  );
  const event: AgentEventRecord = {
    id: `evt_${crypto.randomUUID()}`,
    workflowId,
    ...eventMeta,
    agentName: "OwnershipVerificationAgent",
    action: "evaluate_verification_answers_deterministic",
    status: "degraded",
    summary: `Deterministic verification evaluation completed: recommendation="${evaluation.recommendation}". Escalated for finder review.`,
    details: {
      recommendation: evaluation.recommendation,
      matchRatio: evaluation.matchRatio,
    },
    relatedReportId: foundReport.id,
    relatedMatchId: matchId,
    relatedClaimId: claimId,
    durationMs: Date.now() - start,
    createdAt: new Date().toISOString(),
  };
  await storage.recordAgentEvent(event);
  return { evaluation, event };
}
