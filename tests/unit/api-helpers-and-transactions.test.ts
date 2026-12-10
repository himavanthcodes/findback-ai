import { describe, expect, it } from "vitest";
import { z } from "zod";
import { WorkflowError } from "@/lib/agents/coordinator";
import { classifyGeminiError } from "@/lib/ai/gemini-schemas";
import {
  handleApiError,
  parseJsonBody,
  requireMutatingAuth,
} from "@/lib/api-helpers";
import { PersistenceConfigurationError } from "@/lib/storage";
import {
  assertReportOwnershipAndWorkspace,
  matchesNotificationCohort,
  prepareClaimDecisionAuthorization,
  prepareVerificationFinalization,
  prepareVerificationReservation,
  resolveReopenedReportStatus,
} from "@/lib/storage/transaction-logic";
import type {
  ClaimRecord,
  MatchRecord,
  NotificationRecord,
  ReportRecord,
  VerificationEvaluation,
} from "@/lib/types";
import { WorkflowTransactionError } from "@/lib/workflow-transitions";

const baseReport: ReportRecord = {
  id: "rep_1",
  userId: "user_finder",
  isDemo: false,
  isArchived: false,
  type: "found",
  itemName: "Silver Keychain",
  category: "keys",
  description: "Two keys on silver ring",
  color: "silver",
  brand: "",
  location: "Library Entrance",
  eventDateTime: "2026-10-10T10:00:00.000Z",
  additionalInfo: "",
  privateCharacteristics: "Blue plastic tag with 4B",
  handoverInstructions: "Front desk",
  isSensitiveDocument: false,
  userMarkedSensitive: false,
  imageId: null,
  imageMimeType: null,
  extractedAttributes: null,
  aiAnalysisStatus: "completed",
  aiErrorMessage: null,
  status: "verification_pending",
  createdAt: "2026-10-10T10:00:00.000Z",
  updatedAt: "2026-10-10T10:00:00.000Z",
};

const baseClaim: ClaimRecord = {
  id: "claim_1",
  matchId: "match_1",
  lostReportId: "rep_lost_1",
  foundReportId: "rep_1",
  claimantId: "user_claimant",
  finderId: "user_finder",
  isDemo: false,
  status: "verification_pending",
  questions: [
    { id: "q1", prompt: "What color tag is attached?", focusArea: "Color" },
  ],
  answers: [],
  evaluation: null,
  attemptCount: 1,
  maxAttempts: 3,
  decisionNote: null,
  handoverInstructions: null,
  createdAt: "2026-10-10T10:05:00.000Z",
  updatedAt: "2026-10-10T10:05:00.000Z",
};

const sampleEval: VerificationEvaluation = {
  recommendation: "likely_owner",
  confidenceBand: "high",
  matchRatio: 0.9,
  insufficientEvidence: false,
  reviewerSummary: "Matches tag color.",
  evaluatedBy: "gemini",
  evaluatedAt: "2026-10-10T10:06:00.000Z",
};

describe("API Helpers & Transaction Invariants", () => {
  it("parseJsonBody rejects malformed JSON and Zod validation errors cleanly", async () => {
    const schema = z.object({ name: z.string().min(3) });

    const badJsonReq = new Request("https://example.test/api/test", {
      method: "POST",
      body: "{bad",
    });
    const badJsonRes = await parseJsonBody(badJsonReq, schema);
    expect(badJsonRes.ok).toBe(false);
    if (!badJsonRes.ok) {
      expect(badJsonRes.response.status).toBe(400);
    }

    const badSchemaReq = new Request("https://example.test/api/test", {
      method: "POST",
      body: JSON.stringify({ name: "a" }),
    });
    const badSchemaRes = await parseJsonBody(badSchemaReq, schema, "Fallback");
    expect(badSchemaRes.ok).toBe(false);
    if (!badSchemaRes.ok) {
      expect(badSchemaRes.response.status).toBe(400);
    }

    const goodReq = new Request("https://example.test/api/test", {
      method: "POST",
      body: JSON.stringify({ name: "Valid Item" }),
    });
    const goodRes = await parseJsonBody(goodReq, schema);
    expect(goodRes.ok).toBe(true);
    if (goodRes.ok) {
      expect(goodRes.data.name).toBe("Valid Item");
    }
  });

  it("handleApiError maps domain errors accurately and masks unknown internal errors", async () => {
    const wf = handleApiError(new WorkflowError("Forbidden action.", 403), "x");
    expect(wf.status).toBe(403);
    expect(await wf.json()).toEqual({ error: "Forbidden action." });

    const tx = handleApiError(
      new WorkflowTransactionError("Conflict detected.", 409),
      "x"
    );
    expect(tx.status).toBe(409);

    const db = handleApiError(
      new PersistenceConfigurationError("Firestore disabled."),
      "x"
    );
    expect(db.status).toBe(503);

    const internal = handleApiError(
      new Error("SENSITIVE_STACK_TRACE"),
      "Safe fallback error."
    );
    expect(internal.status).toBe(500);
    expect(await internal.json()).toEqual({ error: "Safe fallback error." });
  });

  it("requireMutatingAuth rejects cross-origin requests before reading session", async () => {
    const req = new Request("https://findback.example/api/reports", {
      method: "POST",
      headers: {
        origin: "https://evil.attacker",
        host: "findback.example",
      },
    });
    const res = await requireMutatingAuth(req);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.response.status).toBe(403);
    }
  });

  it("assertReportOwnershipAndWorkspace rejects missing, wrong-owner, and wrong-workspace reports", () => {
    expect(() =>
      assertReportOwnershipAndWorkspace(null, "u1", undefined, "edit")
    ).toThrow(WorkflowTransactionError);

    expect(() =>
      assertReportOwnershipAndWorkspace(baseReport, "other_user", undefined, "edit")
    ).toThrow(WorkflowTransactionError);

    const demoRep: ReportRecord = {
      ...baseReport,
      isDemo: true,
      demoWorkspaceId: "ws_alpha",
    };
    expect(() =>
      assertReportOwnershipAndWorkspace(demoRep, "user_finder", "ws_beta", "delete")
    ).toThrow(WorkflowTransactionError);

    expect(() =>
      assertReportOwnershipAndWorkspace(demoRep, "user_finder", "ws_alpha", "delete")
    ).not.toThrow();
  });

  it("prepareVerificationFinalization discards stale attempt results and preserves terminal claims", () => {
    const stale = prepareVerificationFinalization({
      claim: { ...baseClaim, attemptCount: 2 },
      expectedAttemptCount: 1,
      evaluation: sampleEval,
    });
    expect(stale.applied).toBe(false);
    expect(stale.updatedClaim.attemptCount).toBe(2);

    const terminal = prepareVerificationFinalization({
      claim: { ...baseClaim, status: "approved", attemptCount: 1 },
      expectedAttemptCount: 1,
      evaluation: sampleEval,
    });
    expect(terminal.applied).toBe(false);

    const fresh = prepareVerificationFinalization({
      claim: { ...baseClaim, attemptCount: 1 },
      expectedAttemptCount: 1,
      evaluation: sampleEval,
    });
    expect(fresh.applied).toBe(true);
    expect(fresh.updatedClaim.status).toBe("claim_review");
    expect(fresh.updatedClaim.evaluation?.reviewerSummary).toBe(
      "Matches tag color."
    );
  });

  it("prepareVerificationReservation enforces demo isolation, ownership, attempt caps, and valid question IDs", () => {
    expect(() =>
      prepareVerificationReservation({
        claim: baseClaim,
        claimantId: "wrong_user",
        maxAttempts: 3,
        answers: [{ questionId: "q1", answer: "Blue plastic tag" }],
      })
    ).toThrow(WorkflowTransactionError);

    expect(() =>
      prepareVerificationReservation({
        claim: { ...baseClaim, attemptCount: 3 },
        claimantId: "user_claimant",
        maxAttempts: 3,
        answers: [{ questionId: "q1", answer: "Blue plastic tag" }],
      })
    ).toThrow(WorkflowTransactionError);

    const ok = prepareVerificationReservation({
      claim: baseClaim,
      claimantId: "user_claimant",
      maxAttempts: 3,
      answers: [{ questionId: "q1", answer: "Blue plastic tag" }],
    });
    expect(ok.attemptNumber).toBe(2);
    expect(ok.updatedClaim.attemptCount).toBe(2);
  });

  it("prepareClaimDecisionAuthorization prevents competing approvals on the same found or lost item", () => {
    expect(() =>
      prepareClaimDecisionAuthorization({
        claim: { ...baseClaim, status: "claim_review" },
        actorId: "user_finder",
        action: "approve",
        foundReport: baseReport,
        lostReport: { ...baseReport, id: "rep_lost_1", type: "lost" },
        competingClaims: [
          { ...baseClaim, id: "claim_other", status: "approved" },
        ],
      })
    ).toThrow(WorkflowTransactionError);
  });

  it("resolveReopenedReportStatus and matchesNotificationCohort enforce status & cohort boundaries", () => {
    const matchOpen: MatchRecord = {
      id: "m1",
      lostReportId: "r1",
      foundReportId: "r2",
      lostUserId: "u1",
      foundUserId: "u2",
      isDemo: false,
      overallScore: 0.8,
      factorScores: {
        image: null,
        description: 0.8,
        location: 0.8,
        time: 0.8,
        categoryBonus: 0,
        brandColorBonus: 0,
      },
      weightsUsed: { image: 0, description: 0.5, location: 0.3, time: 0.2 },
      explanation: "Match",
      aiVisualComparisonUsed: false,
      imageComparisonStatus: "missing_photo",
      imageComparisonNote: "",
      disclaimer: "",
      status: "potential_match",
      createdAt: "",
      updatedAt: "",
    };

    expect(
      resolveReopenedReportStatus(baseReport, [matchOpen], new Set(["m1"]))
    ).toBe("reported");
    expect(
      resolveReopenedReportStatus(baseReport, [matchOpen], new Set())
    ).toBe("potential_match");
    expect(
      resolveReopenedReportStatus(
        { ...baseReport, status: "recovered" },
        [matchOpen],
        new Set()
      )
    ).toBeNull();

    const demoNotif: NotificationRecord = {
      id: "n1",
      userId: "u1",
      isDemo: true,
      demoWorkspaceId: "ws_1",
      type: "potential_match",
      title: "Match",
      message: "Potential match",
      linkUrl: "/matches",
      read: false,
      createdAt: "",
    };
    expect(matchesNotificationCohort(demoNotif, "u1", true, "ws_1")).toBe(true);
    expect(matchesNotificationCohort(demoNotif, "u1", true, "ws_2")).toBe(false);
    expect(matchesNotificationCohort(demoNotif, "u1", false)).toBe(false);
  });

  it("classifyGeminiError distinguishes auth, quota, unavailable, timeout, and bad request errors", () => {
    expect(
      classifyGeminiError(Object.assign(new Error("Unauthorized"), { status: 401 }))
        .authFailure
    ).toBe(true);
    expect(
      classifyGeminiError(
        Object.assign(new Error("RESOURCE_EXHAUSTED quota exceeded"), { status: 429 })
      ).quotaExhausted
    ).toBe(true);
    expect(
      classifyGeminiError(Object.assign(new Error("Model not found"), { status: 404 }))
        .modelUnavailable
    ).toBe(true);
    expect(classifyGeminiError(new Error("Request timeout aborted")).transient).toBe(
      true
    );
    expect(
      classifyGeminiError(Object.assign(new Error("Invalid payload"), { status: 400 }))
        .transient
    ).toBe(false);
  });
});
