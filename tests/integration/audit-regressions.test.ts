import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  orchestrateClaimDecision,
  orchestrateDeleteReport,
  orchestrateInitiateClaim,
  orchestrateNewReport,
  orchestrateRetryAnalysis,
  orchestrateSubmitVerificationAnswers,
  orchestrateUpdateReport,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { GeminiProvider, type GeminiClientLike } from "@/lib/ai/gemini";
import {
  isReportEffectivelySensitive,
  sanitizeAgentEventForViewer,
  sanitizeClaimForViewer,
  sanitizeMatchForViewer,
  sanitizeReportForViewer,
} from "@/lib/sanitize";
import { FirestoreStorageAdapter } from "@/lib/storage/firestore-adapter";
import { LocalJsonStorageAdapter } from "@/lib/storage/local-adapter";
import type { ClaimRecord, ReportRecord } from "@/lib/types";

function makeBaseReport(overrides: Partial<ReportRecord> = {}): ReportRecord {
  const now = new Date().toISOString();
  return {
    id: `rep_${crypto.randomUUID().slice(0, 8)}`,
    userId: "user_a",
    isDemo: false,
    isArchived: false,
    type: "lost",
    itemName: "Black Sony Headphones",
    category: "electronics",
    description: "Black Sony WH-1000XM5 wireless headphones lost on 2nd floor library table",
    color: "Black",
    brand: "Sony",
    location: "Main Library 2nd Floor",
    eventDateTime: "2026-12-10T09:00:00.000Z",
    additionalInfo: "",
    privateCharacteristics: "",
    handoverInstructions: "",
    isSensitiveDocument: false,
    imageId: null,
    imageMimeType: null,
    extractedAttributes: null,
    aiAnalysisStatus: "pending",
    aiErrorMessage: null,
    status: "reported",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Master Prompt 3 Audit & Evaluator Regression Suite", () => {
  let tmpDir: string;
  let storage: LocalJsonStorageAdapter;
  const offlineGemini = new GeminiProvider({ apiKey: "" });

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "findback-audit-"));
    storage = new LocalJsonStorageAdapter(path.join(tmpDir, "db.json"));

    for (const u of [
      { id: "user_claimant_1", email: "c1@campus.edu", name: "Claimant 1", isDemo: false },
      { id: "user_claimant_2", email: "c2@campus.edu", name: "Claimant 2", isDemo: false },
      { id: "user_finder", email: "f@campus.edu", name: "Finder", isDemo: false },
      { id: "user_demo_sarah", email: "sarah.chen@campus.edu", name: "Sarah Demo", isDemo: true },
      { id: "user_demo_alex", email: "alex.rivera@campus.edu", name: "Alex Demo", isDemo: true },
    ]) {
      await storage.createUser({
        ...u,
        campusRole: "student",
        passwordHash: "h",
        passwordSalt: "s",
        createdAt: new Date().toISOString(),
      });
    }
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. Claim response privacy: redacts internal AI evaluation & unauthorized handover for claimants", () => {
    const claim: ClaimRecord = {
      id: "claim_1",
      matchId: "match_1",
      lostReportId: "rep_l1",
      foundReportId: "rep_f1",
      claimantId: "user_claimant_1",
      finderId: "user_finder",
      questions: [{ id: "q_1", prompt: "Describe wear", focusArea: "Wear" }],
      answers: [{ questionId: "q_1", answer: "Small scratch near hinge" }],
      attemptCount: 1,
      maxAttempts: 3,
      evaluation: {
        recommendation: "likely_owner",
        confidenceBand: "high",
        matchRatio: 0.92,
        reviewerSummary: "Matched secret hinge scratch clue cleanly.",
        evaluatedBy: "gemini",
        evaluatedAt: new Date().toISOString(),
      },
      status: "claim_review",
      decisionNote: null,
      handoverInstructions: "Campus Security Room 101",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const forClaimant = sanitizeClaimForViewer(claim, "user_claimant_1");
    expect(forClaimant.evaluation).toBeNull();
    expect(forClaimant.handoverInstructions).toBeNull();

    const forFinder = sanitizeClaimForViewer(claim, "user_finder");
    expect(forFinder.evaluation?.reviewerSummary).toContain("Matched secret");
    expect(forFinder.evaluation?.matchRatio).toBe(0.92);
    expect(forFinder.handoverInstructions).toBe("Campus Security Room 101");

    const approvedForClaimant = sanitizeClaimForViewer(
      { ...claim, status: "approved" },
      "user_claimant_1"
    );
    expect(approvedForClaimant.evaluation).toBeNull();
    expect(approvedForClaimant.handoverInstructions).toBe("Campus Security Room 101");
  });

  it("2. Conflicting claim approval & concurrency: blocks simultaneous approval of two claims on same found item", async () => {
    const found = makeBaseReport({
      id: "rep_found_shared",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Blue star sticker under headband",
      handoverInstructions: "Student Center Desk",
    });
    const lost1 = makeBaseReport({
      id: "rep_lost_c1",
      userId: "user_claimant_1",
      type: "lost",
    });
    const lost2 = makeBaseReport({
      id: "rep_lost_c2",
      userId: "user_claimant_2",
      type: "lost",
    });

    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost1);
    const res1 = await orchestrateNewReport({ report: lost1, storage, gemini: offlineGemini });
    await storage.createReport(lost2);
    const res2 = await orchestrateNewReport({ report: lost2, storage, gemini: offlineGemini });

    const { claim: claim1 } = await orchestrateInitiateClaim({
      matchId: res1.matches[0].id,
      claimantId: "user_claimant_1",
      storage,
      gemini: offlineGemini,
    });
    const { claim: claim2 } = await orchestrateInitiateClaim({
      matchId: res2.matches[0].id,
      claimantId: "user_claimant_2",
      storage,
      gemini: offlineGemini,
    });

    await Promise.all([
      orchestrateSubmitVerificationAnswers({
        claimId: claim1.id,
        claimantId: "user_claimant_1",
        answers: claim1.questions.map((q) => ({
          questionId: q.id,
          answer: "Blue star sticker under headband",
        })),
        storage,
        gemini: offlineGemini,
      }),
      orchestrateSubmitVerificationAnswers({
        claimId: claim2.id,
        claimantId: "user_claimant_2",
        answers: claim2.questions.map((q) => ({
          questionId: q.id,
          answer: "Blue star sticker under headband",
        })),
        storage,
        gemini: offlineGemini,
      }),
    ]);

    const race = await Promise.allSettled([
      orchestrateClaimDecision({
        claimId: claim1.id,
        actorId: "user_finder",
        action: "approve",
        storage,
      }),
      orchestrateClaimDecision({
        claimId: claim2.id,
        actorId: "user_finder",
        action: "approve",
        storage,
      }),
    ]);

    const fulfilled = race.filter((r) => r.status === "fulfilled");
    const rejected = race.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
  });

  it("3. Concurrent verification attempts & question validation: enforces attempt limit and rejects invalid/duplicate question IDs", async () => {
    const found = makeBaseReport({
      id: "rep_found_v",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Red lightning bolt decal; matte travel pouch",
      handoverInstructions: "Library Desk",
    });
    const lost = makeBaseReport({
      id: "rep_lost_v",
      userId: "user_claimant_1",
      type: "lost",
    });

    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost);
    const lRes = await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });

    const { claim } = await orchestrateInitiateClaim({
      matchId: lRes.matches[0].id,
      claimantId: "user_claimant_1",
      storage,
      gemini: offlineGemini,
    });

    // Reject unknown question ID
    await expect(
      orchestrateSubmitVerificationAnswers({
        claimId: claim.id,
        claimantId: "user_claimant_1",
        answers: claim.questions.map((q, i) => ({
          questionId: i === 0 ? "q_forged" : q.id,
          answer: "test answer details",
        })),
        storage,
        gemini: offlineGemini,
      })
    ).rejects.toThrow(WorkflowError);

    // Reject duplicate question ID
    if (claim.questions.length >= 2) {
      await expect(
        orchestrateSubmitVerificationAnswers({
          claimId: claim.id,
          claimantId: "user_claimant_1",
          answers: claim.questions.map(() => ({
            questionId: claim.questions[0].id,
            answer: "duplicate id attempt",
          })),
          storage,
          gemini: offlineGemini,
        })
      ).rejects.toThrow(WorkflowError);
    }

    // Attempt counter must remain 0 after validation failures
    expect((await storage.getClaimById(claim.id))?.attemptCount).toBe(0);

    // Fire 5 concurrent valid verification submissions when maxAttempts=3
    const validAnswers = claim.questions.map((q) => ({
      questionId: q.id,
      answer: "Red lightning bolt decal and matte travel pouch",
    }));
    const concurrent = await Promise.allSettled(
      Array.from({ length: 5 }).map(() =>
        orchestrateSubmitVerificationAnswers({
          claimId: claim.id,
          claimantId: "user_claimant_1",
          answers: validAnswers,
          storage,
          gemini: offlineGemini,
        })
      )
    );

    const successes = concurrent.filter((r) => r.status === "fulfilled");
    const failures = concurrent.filter((r) => r.status === "rejected");
    expect(successes.length).toBe(3);
    expect(failures.length).toBe(2);
    expect((await storage.getClaimById(claim.id))?.attemptCount).toBe(3);
  });

  it("4. Telemetry privacy & demo isolation: scrubs unauthorized agent summaries and isolates demo workspaces", async () => {
    const secretEvent = sanitizeAgentEventForViewer(
      {
        id: "evt_1",
        workflowId: "wf_1",
        isDemo: false,
        participantIds: ["user_finder"],
        agentName: "ItemIntelligenceAgent",
        action: "multimodal_image_and_text_analysis",
        status: "completed",
        summary: 'Extracted attributes for "Passport of John Doe" under rep_abc123.',
        relatedReportId: "rep_abc123",
        relatedClaimId: "claim_xyz",
        durationMs: 1200,
        createdAt: new Date().toISOString(),
      },
      null
    );

    expect(secretEvent.summary).not.toContain("Passport of John Doe");
    expect(secretEvent.summary).not.toContain("rep_abc123");
    expect(secretEvent.relatedClaimId).toBeUndefined();
    expect(secretEvent.relatedReportId).toBeUndefined();

    // Two visitors using same Sarah/Alex demo IDs in different demoWorkspaces must NEVER match
    const sarahWs1 = makeBaseReport({
      id: "rep_ws1_lost",
      userId: "user_demo_sarah",
      isDemo: true,
      demoWorkspaceId: "ws_visitor_1",
      type: "lost",
    });
    const alexWs2 = makeBaseReport({
      id: "rep_ws2_found",
      userId: "user_demo_alex",
      isDemo: true,
      demoWorkspaceId: "ws_visitor_2",
      type: "found",
      privateCharacteristics: "Secret sticker",
      handoverInstructions: "Desk 1",
    });

    await storage.createReport(sarahWs1);
    await orchestrateNewReport({ report: sarahWs1, storage, gemini: offlineGemini });
    await storage.createReport(alexWs2);
    const crossRes = await orchestrateNewReport({
      report: alexWs2,
      storage,
      gemini: offlineGemini,
    });
    expect(crossRes.matches).toHaveLength(0);
  });

  it("5. Sensitive image preservation & attribute redaction: preserves user-marked sensitivity flags even when AI returns suggestedSensitive=false", async () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");

    const negativeAiClient: GeminiClientLike = {
      interactions: {
        async create() {
          return {
            output_text: JSON.stringify({
              normalizedCategory: "wallets_bags",
              objectType: "leather wallet",
              primaryColors: ["brown"],
              brand: "Fossil",
              material: "leather",
              distinguishingCues: ["contains campus badge 9941"],
              suggestedSensitive: false,
              summary: "Brown leather wallet containing badge 9941",
            }),
          };
        },
      },
    };
    const aiGemini = new GeminiProvider({ apiKey: "k", client: negativeAiClient });

    await storage.saveImage({
      id: "img_priv",
      ownerId: "user_finder",
      reportId: "rep_priv_found",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPng,
      isSensitive: true,
      createdAt: new Date().toISOString(),
    });

    const report = makeBaseReport({
      id: "rep_priv_found",
      userId: "user_finder",
      type: "found",
      itemName: "Brown Leather Wallet",
      category: "wallets_bags",
      description: "Brown leather wallet found near library entrance",
      color: "Brown",
      brand: "Fossil",
      privateCharacteristics: "Has gym tag",
      handoverInstructions: "Front Desk",
      isSensitiveDocument: true,
      userMarkedSensitive: true,
      imageId: "img_priv",
      imageMimeType: "image/png",
    });
    await storage.createReport(report);

    const res = await orchestrateNewReport({ report, storage, gemini: aiGemini });
    expect(res.report.isSensitiveDocument).toBe(true);
    expect((await storage.getImageById("img_priv"))?.isSensitive).toBe(true);

    // Public/unauthorized viewer must see neither imageUrl nor extractedAttributes
    const publicView = sanitizeReportForViewer(res.report, { viewerId: null });
    expect(publicView.imageRestricted).toBe(true);
    expect(publicView.imageUrl).toBeNull();
    expect(publicView.extractedAttributes).toBeNull();
  });

  it("6. Stale match dismissal & terminal state protection: dismisses below-threshold/incompatible matches on edit and blocks retry on terminal reports", async () => {
    const found = makeBaseReport({
      id: "rep_f_stale",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Yellow tape on band",
      handoverInstructions: "Security",
    });
    const lost = makeBaseReport({
      id: "rep_l_stale",
      userId: "user_claimant_1",
      type: "lost",
    });

    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost);
    const lRes = await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });
    expect(lRes.matches).toHaveLength(1);

    // Edit lost report into a completely different category & item so match becomes incompatible
    const updated = await orchestrateUpdateReport({
      reportId: lost.id,
      actorId: "user_claimant_1",
      action: "edit",
      patch: {
        itemName: "Calculus Textbook 4th Edition",
        category: "books_stationery",
        description: "Hardcover calculus textbook lost in Chemistry auditorium",
        color: "Blue",
        brand: "Pearson",
        location: "Chemistry Hall",
      },
      storage,
      gemini: offlineGemini,
    });
    expect(updated.updatedMatches).toBe(1);
    const matchAfter = (await storage.listMatchesByReportId(lost.id))[0];
    expect(matchAfter.status).toBe("dismissed");
    expect((await storage.getReportById(lost.id))?.status).toBe("reported");

    // Terminal report retry rejection
    await storage.updateReport(lost.id, { status: "recovered" });
    await expect(
      orchestrateRetryAnalysis({
        reportId: lost.id,
        actorId: "user_claimant_1",
        storage,
        gemini: offlineGemini,
      })
    ).rejects.toThrow(WorkflowError);
  });

  it("7. Serverless deadline handling: skips AI calls safely when shared pipeline deadline is already tight", async () => {
    let calls = 0;
    const mockClient: GeminiClientLike = {
      interactions: {
        async create() {
          calls += 1;
          return { output_text: "{}" };
        },
      },
    };
    const gemini = new GeminiProvider({ apiKey: "k", client: mockClient });

    await expect(
      gemini.analyzeItem({
        itemName: "Keys",
        category: "keys",
        description: "Silver Honda keys with blue tag",
        color: "Silver",
        brand: "Honda",
        additionalInfo: "",
        deadlineAt: Date.now() + 500, // tighter than minimum headroom
      })
    ).rejects.toThrow(/deadline/i);

    expect(calls).toBe(0);
  });

  it("8. Notification isolation & rejected-claim orphan cleanup: isolates markAllNotificationsRead by demoWorkspaceId", async () => {
    await storage.createNotification({
      id: "notif_ws_1",
      userId: "user_demo_sarah",
      isDemo: true,
      demoWorkspaceId: "ws_1",
      type: "potential_match",
      title: "WS1 Match",
      message: "Match in workspace 1",
      linkUrl: "/matches",
      read: false,
      createdAt: new Date().toISOString(),
    });
    await storage.createNotification({
      id: "notif_ws_2",
      userId: "user_demo_sarah",
      isDemo: true,
      demoWorkspaceId: "ws_2",
      type: "potential_match",
      title: "WS2 Match",
      message: "Match in workspace 2",
      linkUrl: "/matches",
      read: false,
      createdAt: new Date().toISOString(),
    });

    const markedWs1 = await storage.markAllNotificationsRead(
      "user_demo_sarah",
      true,
      "ws_1"
    );
    expect(markedWs1).toBe(1);
    expect(
      await storage.countUnreadNotifications("user_demo_sarah", true, "ws_1")
    ).toBe(0);
    expect(
      await storage.countUnreadNotifications("user_demo_sarah", true, "ws_2")
    ).toBe(1);
  });

  it("9. Stale out-of-order verification evaluations are discarded in both Local & Firestore adapters and never modify terminal claims", async () => {
    const found = makeBaseReport({
      id: "rep_f_stale_eval",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Purple butterfly sticker inside",
      handoverInstructions: "Front Desk",
    });
    const lost = makeBaseReport({
      id: "rep_l_stale_eval",
      userId: "user_claimant_1",
      type: "lost",
    });
    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost);
    const lRes = await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });
    const { claim } = await orchestrateInitiateClaim({
      matchId: lRes.matches[0].id,
      claimantId: "user_claimant_1",
      storage,
      gemini: offlineGemini,
    });

    const ans1 = claim.questions.map((q) => ({ questionId: q.id, answer: "Wrong guess one" }));
    const ans2 = claim.questions.map((q) => ({ questionId: q.id, answer: "Purple butterfly sticker inside" }));

    await storage.reserveVerificationAttemptAtomic({
      claimId: claim.id,
      claimantId: "user_claimant_1",
      maxAttempts: 3,
      answers: ans1,
    });
    await storage.reserveVerificationAttemptAtomic({
      claimId: claim.id,
      claimantId: "user_claimant_1",
      maxAttempts: 3,
      answers: ans2,
    });

    const newerEval = {
      recommendation: "likely_owner" as const,
      confidenceBand: "high" as const,
      matchRatio: 0.95,
      reviewerSummary: "Matches attempt 2",
      evaluatedBy: "deterministic" as const,
      evaluatedAt: new Date().toISOString(),
    };
    const olderEval = {
      recommendation: "mismatch" as const,
      confidenceBand: "low" as const,
      matchRatio: 0.05,
      reviewerSummary: "Stale attempt 1 mismatch",
      evaluatedBy: "deterministic" as const,
      evaluatedAt: new Date().toISOString(),
    };

    const res2 = await storage.finalizeVerificationEvaluationAtomic({
      claimId: claim.id,
      expectedAttemptCount: 2,
      evaluation: newerEval,
    });
    expect(res2.applied).toBe(true);

    // Out-of-order late completion for attempt 1 must be discarded safely
    const res1 = await storage.finalizeVerificationEvaluationAtomic({
      claimId: claim.id,
      expectedAttemptCount: 1,
      evaluation: olderEval,
    });
    expect(res1.applied).toBe(false);
    expect(res1.claim.evaluation?.reviewerSummary).toBe("Matches attempt 2");

    // Terminal claim must reject late evaluations too
    await orchestrateClaimDecision({
      claimId: claim.id,
      actorId: "user_finder",
      action: "approve",
      storage,
    });
    const afterApprove = await storage.finalizeVerificationEvaluationAtomic({
      claimId: claim.id,
      expectedAttemptCount: 2,
      evaluation: olderEval,
    });
    expect(afterApprove.applied).toBe(false);
    expect(afterApprove.claim.status).toBe("approved");

    // Verify FirestoreStorageAdapter also discards mismatched attemptCount atomically
    const origFetch = globalThis.fetch;
    try {
      const staleFirestoreClaim = {
        ...claim,
        attemptCount: 2,
        status: "claim_review",
        evaluation: newerEval,
      };
      let committed = false;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(":beginTransaction")) {
          return new Response(JSON.stringify({ transaction: "tx_mock" }), { status: 200 });
        }
        if (url.includes(`/claims/${claim.id}`)) {
          return new Response(
            JSON.stringify({ fields: { payload: { stringValue: JSON.stringify(staleFirestoreClaim) } } }),
            { status: 200 }
          );
        }
        if (url.includes(":commit")) {
          committed = true;
          return new Response(JSON.stringify({}), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const fsAdapter = new FirestoreStorageAdapter("demo-proj", "", {
        mode: "service-account-json",
        getAccessToken: async () => "mock-token",
      });
      const fsOut = await fsAdapter.finalizeVerificationEvaluationAtomic({
        claimId: claim.id,
        expectedAttemptCount: 1,
        evaluation: olderEval,
      });
      expect(fsOut.applied).toBe(false);
      expect(fsOut.claim.evaluation?.reviewerSummary).toBe("Matches attempt 2");
      expect(committed).toBe(true); // Empty write batch commit or rollback cleanly preserves claim
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("10. Degraded/unclassified images without identifying text stay restricted for non-owners", async () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");
    await storage.saveImage({
      id: "img_unclassified",
      ownerId: "user_finder",
      reportId: "rep_unclassified",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPng,
      isSensitive: false,
      createdAt: new Date().toISOString(),
    });
    const genericReport = makeBaseReport({
      id: "rep_unclassified",
      userId: "user_finder",
      type: "found",
      itemName: "Small Plastic Item",
      category: "other",
      description: "Found flat rectangular plastic item near cafeteria entrance",
      color: "White",
      brand: "",
      privateCharacteristics: "Has gold chip on corner",
      handoverInstructions: "Union Desk",
      isSensitiveDocument: false,
      imageId: "img_unclassified",
      imageMimeType: "image/png",
    });
    await storage.createReport(genericReport);

    const res = await orchestrateNewReport({
      report: genericReport,
      storage,
      gemini: offlineGemini,
    });
    expect(res.report.aiAnalysisStatus).toBe("degraded");
    expect(isReportEffectivelySensitive(res.report)).toBe(true);

    const publicView = sanitizeReportForViewer(res.report, { viewerId: "user_claimant_1" });
    expect(publicView.imageRestricted).toBe(true);
    expect(publicView.imageUrl).toBeNull();

    const ownerView = sanitizeReportForViewer(res.report, { viewerId: "user_finder" });
    expect(ownerView.imageRestricted).toBe(false);
    expect(ownerView.imageUrl).toBe("/api/images/img_unclassified");
  });

  it("11. Verification questions scrub leaked prompt AND focusArea tokens using safe neutral templates", async () => {
    const leakyClient: GeminiClientLike = {
      interactions: {
        async create() {
          return {
            output_text: JSON.stringify({
              questions: [
                {
                  id: "ai_q1",
                  prompt: "Did you put the dragonhawk sticker inside the battery bay?",
                  focusArea: "dragonhawk sticker bay",
                },
              ],
            }),
          };
        },
      },
    };
    const leakyGemini = new GeminiProvider({ apiKey: "k", client: leakyClient });
    const found = makeBaseReport({
      id: "rep_f_leak",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Dragonhawk sticker inside battery bay",
      handoverInstructions: "Desk 1",
    });

    const { questions } = await leakyGemini.generateVerificationQuestions(found);
    expect(questions).toHaveLength(1);
    expect(questions[0].prompt.toLowerCase()).not.toContain("dragonhawk");
    expect(questions[0].focusArea.toLowerCase()).not.toContain("dragonhawk");
    expect(questions[0].focusArea).toBe("Distinguishing physical markings");
  });

  it("12. Sensitive visual comparison rationales are redacted from stored & returned match explanations", async () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");
    await storage.saveImage({
      id: "img_vis_f",
      ownerId: "user_finder",
      reportId: "rep_vis_f",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPng,
      isSensitive: true,
      createdAt: new Date().toISOString(),
    });
    await storage.saveImage({
      id: "img_vis_l",
      ownerId: "user_claimant_1",
      reportId: "rep_vis_l",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPng,
      isSensitive: true,
      createdAt: new Date().toISOString(),
    });

    const rationalClient: GeminiClientLike = {
      interactions: {
        async create(params) {
          const s = JSON.stringify(params.input);
          if (s.includes("Compare these two lost-and-found photos")) {
            return {
              output_text: JSON.stringify({
                similarityScore: 0.94,
                matchingVisualCues: ["same blue badge"],
                differences: [],
                rationale: "Both show ID number 99881122 belonging to Jordan Smith.",
              }),
            };
          }
          return {
            output_text: JSON.stringify({
              normalizedCategory: "id_cards_documents",
              objectType: "id card",
              primaryColors: ["white", "blue"],
              brand: null,
              material: "plastic",
              distinguishingCues: [],
              suggestedSensitive: true,
              summary: "Campus ID card",
            }),
          };
        },
      },
    };
    const aiGemini = new GeminiProvider({ apiKey: "k", client: rationalClient });

    const fRep = makeBaseReport({
      id: "rep_vis_f",
      userId: "user_finder",
      type: "found",
      itemName: "University ID Card",
      category: "id_cards_documents",
      description: "Found university ID card near Science Hall",
      color: "White",
      brand: "University",
      privateCharacteristics: "Student badge corner notch",
      handoverInstructions: "Security",
      isSensitiveDocument: true,
      userMarkedSensitive: true,
      imageId: "img_vis_f",
      imageMimeType: "image/png",
    });
    const lRep = makeBaseReport({
      id: "rep_vis_l",
      userId: "user_claimant_1",
      type: "lost",
      itemName: "University ID Card",
      category: "id_cards_documents",
      description: "Lost university ID card near Science Hall",
      color: "White",
      brand: "University",
      imageId: "img_vis_l",
      imageMimeType: "image/png",
    });

    await storage.createReport(fRep);
    await orchestrateNewReport({ report: fRep, storage, gemini: aiGemini });
    await storage.createReport(lRep);
    const lRes = await orchestrateNewReport({ report: lRep, storage, gemini: aiGemini });

    expect(lRes.matches).toHaveLength(1);
    expect(lRes.matches[0].explanation).not.toContain("99881122");
    expect(lRes.matches[0].explanation).not.toContain("Jordan Smith");

    // Legacy historical match with rationale is also redacted by sanitizeMatchForViewer
    const sanitizedLegacy = sanitizeMatchForViewer(
      {
        ...lRes.matches[0],
        explanation: "Visual similarity 94% (Shows ID 99881122 Jordan Smith). Description 90%.",
      },
      lRep,
      fRep,
      "user_claimant_1",
      false
    );
    expect(sanitizedLegacy.explanation).not.toContain("99881122");
    expect(sanitizedLegacy.explanation).toContain("visual details protected");
  });

  it("13. Active verification matches are preserved when report is edited, and dismissed matches reactivate cleanly with deduplicated notifications", async () => {
    const found = makeBaseReport({
      id: "rep_f_react",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Blue tape on strap",
      handoverInstructions: "Desk 1",
    });
    const lost = makeBaseReport({
      id: "rep_l_react",
      userId: "user_claimant_1",
      type: "lost",
    });

    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost);
    const initial = await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });
    const matchId = initial.matches[0].id;

    // 1. Edit lost report temporarily away from found item -> dismissed & report returns to reported
    await orchestrateUpdateReport({
      reportId: lost.id,
      actorId: "user_claimant_1",
      action: "edit",
      patch: {
        itemName: "Silver Bose Studio Buds",
        brand: "Bose",
        color: "Silver",
        location: "Sports Stadium",
        description: "Silver Bose in-ear earbuds in round white charging case",
        eventDateTime: "2026-10-01T09:00:00.000Z",
      },
      storage,
      gemini: offlineGemini,
    });
    expect((await storage.getMatchById(matchId))?.status).toBe("dismissed");
    expect((await storage.getReportById(lost.id))?.status).toBe("reported");

    // 2. Edit back into strong alignment -> dismissed match reactivates cleanly to potential_match
    await orchestrateUpdateReport({
      reportId: lost.id,
      actorId: "user_claimant_1",
      action: "edit",
      patch: {
        itemName: "Black Sony Headphones",
        brand: "Sony",
        color: "Black",
        location: "Main Library 2nd Floor",
        description: "Black Sony WH-1000XM5 wireless headphones lost on 2nd floor library table",
        eventDateTime: "2026-12-10T09:00:00.000Z",
      },
      storage,
      gemini: offlineGemini,
    });
    expect((await storage.getMatchById(matchId))?.status).toBe("potential_match");
    expect((await storage.getReportById(lost.id))?.status).toBe("potential_match");
    expect((await storage.getReportById(found.id))?.status).toBe("potential_match");

    const notifsBeforeRetry = (await storage.listNotificationsForUser("user_claimant_1")).filter(
      (n) => n.relatedMatchId === matchId
    ).length;

    // Repeated recalculation must NOT duplicate reactivation notifications
    await orchestrateRetryAnalysis({
      reportId: lost.id,
      actorId: "user_claimant_1",
      storage,
      gemini: offlineGemini,
    });
    const notifsAfterRetry = (await storage.listNotificationsForUser("user_claimant_1")).filter(
      (n) => n.relatedMatchId === matchId
    ).length;
    expect(notifsAfterRetry).toBe(notifsBeforeRetry);

    // 3. Initiate active verification, then edit allowed field -> match MUST stay verification_pending (never dismissed)
    const { claim } = await orchestrateInitiateClaim({
      matchId,
      claimantId: "user_claimant_1",
      storage,
      gemini: offlineGemini,
    });
    expect((await storage.getMatchById(matchId))?.status).toBe("verification_pending");

    await orchestrateUpdateReport({
      reportId: lost.id,
      actorId: "user_claimant_1",
      action: "edit",
      patch: {
        color: "Silver",
        brand: "Bose",
        location: "North Gate",
        description: "Unrelated text change while claim is pending verification",
      },
      storage,
      gemini: offlineGemini,
    });
    expect((await storage.getMatchById(matchId))?.status).toBe("verification_pending");
    expect((await storage.getClaimById(claim.id))?.status).toBe("verification_pending");
  });

  it("14. Atomic withdrawal/deletion protects approved items and cleans up rejected claims on deletion", async () => {
    const found = makeBaseReport({
      id: "rep_f_del",
      userId: "user_finder",
      type: "found",
      privateCharacteristics: "Green keychain tag",
      handoverInstructions: "Desk 2",
    });
    const lost = makeBaseReport({
      id: "rep_l_del",
      userId: "user_claimant_1",
      type: "lost",
    });
    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost);
    const lRes = await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });
    const { claim } = await orchestrateInitiateClaim({
      matchId: lRes.matches[0].id,
      claimantId: "user_claimant_1",
      storage,
      gemini: offlineGemini,
    });
    await orchestrateSubmitVerificationAnswers({
      claimId: claim.id,
      claimantId: "user_claimant_1",
      answers: claim.questions.map((q) => ({ questionId: q.id, answer: "Green keychain tag" })),
      storage,
      gemini: offlineGemini,
    });
    // Finder rejects claim -> report deletion allowed & orphaned rejected claim removed atomically
    await orchestrateClaimDecision({
      claimId: claim.id,
      actorId: "user_finder",
      action: "reject",
      storage,
    });
    await orchestrateDeleteReport({
      reportId: lost.id,
      actorId: "user_claimant_1",
      storage,
    });
    expect(await storage.getReportById(lost.id)).toBeNull();
    expect(await storage.getClaimById(claim.id)).toBeNull();
    expect((await storage.getReportById(found.id))?.status).toBe("reported");
  });
});
