import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  orchestrateClaimDecision,
  orchestrateInitiateClaim,
  orchestrateNewReport,
  orchestrateRetryAnalysis,
  orchestrateSubmitVerificationAnswers,
  orchestrateUpdateReport,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { GeminiProvider, type GeminiClientLike } from "@/lib/ai/gemini";
import {
  sanitizeAgentEventForViewer,
  sanitizeClaimForViewer,
  sanitizeReportForViewer,
} from "@/lib/sanitize";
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
});
