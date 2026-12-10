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
  WorkflowError,
} from "@/lib/agents/coordinator";
import { GeminiProvider, type GeminiClientLike } from "@/lib/ai/gemini";
import { sanitizeReportForViewer } from "@/lib/sanitize";
import { LocalJsonStorageAdapter } from "@/lib/storage/local-adapter";
import type { ReportRecord } from "@/lib/types";

describe("Full Multi-Agent Lost & Found Integration Workflow", () => {
  let tmpDir: string;
  let storage: LocalJsonStorageAdapter;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "findback-test-"));
    storage = new LocalJsonStorageAdapter(path.join(tmpDir, "db.json"));

    await storage.createUser({
      id: "user_owner",
      email: "owner@campus.edu",
      name: "Sarah",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "user_finder",
      email: "finder@campus.edu",
      name: "Alex",
      campusRole: "staff",
      passwordHash: "h",
      passwordSalt: "s",
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "user_intruder",
      email: "intruder@campus.edu",
      name: "Eve",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      createdAt: new Date().toISOString(),
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("runs Lost -> Found -> Match -> Notification -> Verification -> Approval -> Recovery end-to-end (including Gemini failure degradation)", async () => {
    const failingGemini = new GeminiProvider({ apiKey: "" }); // simulates unavailable Gemini

    const lostReport: ReportRecord = {
      id: "rep_lost_1",
      userId: "user_owner",
      type: "lost",
      itemName: "Navy Herschel Backpack",
      category: "wallets_bags",
      description: "Navy blue Herschel canvas backpack with laptop sleeve left near Main Library 2nd floor",
      color: "Navy Blue",
      brand: "Herschel",
      location: "Main Library 2nd Floor",
      eventDateTime: "2026-12-10T09:00:00.000Z",
      additionalInfo: "Contains silver water bottle and green frog keychain",
      privateCharacteristics: "",
      handoverInstructions: "",
      isSensitiveDocument: false,
      imageId: null,
      imageMimeType: null,
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await storage.createReport(lostReport);

    const lostRes = await orchestrateNewReport({
      report: lostReport,
      storage,
      gemini: failingGemini,
    });
    expect(lostRes.report.aiAnalysisStatus).toBe("degraded");
    expect(lostRes.matches).toHaveLength(0);

    const foundReport: ReportRecord = {
      id: "rep_found_1",
      userId: "user_finder",
      type: "found",
      itemName: "Herschel Backpack (Navy)",
      category: "wallets_bags",
      description: "Found navy Herschel backpack on study table at Main Library 2nd Floor",
      color: "Navy",
      brand: "Herschel",
      location: "Main Library 2nd Floor",
      eventDateTime: "2026-12-10T10:15:00.000Z",
      additionalInfo: "",
      privateCharacteristics: "Green frog keychain clipped inside front pocket and physics notebook",
      handoverInstructions: "Collect at Main Library Front Security Desk with photo ID",
      isSensitiveDocument: true,
      imageId: "img_secret_1",
      imageMimeType: "image/png",
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await storage.createReport(foundReport);

    const foundRes = await orchestrateNewReport({
      report: foundReport,
      storage,
      gemini: failingGemini,
    });

    // Automatic match created & duplicate prevented
    expect(foundRes.matches).toHaveLength(1);
    const match = foundRes.matches[0];
    expect(match.overallScore).toBeGreaterThanOrEqual(0.52);
    expect(match.factorScores.image).toBeNull();

    // Re-running MatchDetective via retry must NOT create duplicate match
    const workingMockClient: GeminiClientLike = {
      interactions: {
        async create() {
          return {
            output_text: JSON.stringify({
              normalizedCategory: "wallets_bags",
              objectType: "backpack",
              primaryColors: ["navy"],
              brand: "Herschel",
              material: "canvas",
              distinguishingCues: ["laptop sleeve"],
              suggestedSensitive: false,
              summary: "Navy Herschel canvas backpack",
            }),
          };
        },
      },
    };
    const recoveredGemini = new GeminiProvider({
      apiKey: "valid-key",
      client: workingMockClient,
    });

    const retryRes = await orchestrateRetryAnalysis({
      reportId: lostReport.id,
      actorId: "user_owner",
      storage,
      gemini: recoveredGemini,
    });
    expect(retryRes.report.aiAnalysisStatus).toBe("completed");
    expect(await storage.listAllMatches()).toHaveLength(1);

    // Privacy check: claimant/public viewer cannot see privateCharacteristics, handoverInstructions, or sensitive image
    const sanitizedForOwnerBeforeApproval = sanitizeReportForViewer(foundReport, {
      viewerId: "user_owner",
      isApprovedClaimant: false,
    });
    expect(sanitizedForOwnerBeforeApproval.privateCharacteristics).toBeUndefined();
    expect(sanitizedForOwnerBeforeApproval.handoverInstructions).toBeUndefined();
    expect(sanitizedForOwnerBeforeApproval.imageRestricted).toBe(true);
    expect(sanitizedForOwnerBeforeApproval.imageUrl).toBeNull();

    // Unauthorized user cannot retry someone else's report or claim someone else's match
    await expect(
      orchestrateRetryAnalysis({
        reportId: lostReport.id,
        actorId: "user_intruder",
        storage,
        gemini: failingGemini,
      })
    ).rejects.toThrow(WorkflowError);

    await expect(
      orchestrateInitiateClaim({
        matchId: match.id,
        claimantId: "user_intruder",
        storage,
        gemini: failingGemini,
      })
    ).rejects.toThrow(WorkflowError);

    // Owner initiates verification
    const { claim } = await orchestrateInitiateClaim({
      matchId: match.id,
      claimantId: "user_owner",
      storage,
      gemini: failingGemini,
    });
    expect(claim.questions.length).toBeGreaterThanOrEqual(2);
    for (const q of claim.questions) {
      expect(q.prompt).not.toContain("physics notebook");
    }

    // Owner submits verification answers
    const submitted = await orchestrateSubmitVerificationAnswers({
      claimId: claim.id,
      claimantId: "user_owner",
      answers: claim.questions.map((q) => ({
        questionId: q.id,
        answer: "Green frog keychain in front pocket and physics notebook inside, lost at Main Library",
      })),
      storage,
      gemini: failingGemini,
    });
    expect(submitted.claim.status).toBe("claim_review");
    expect(submitted.claim.evaluation?.recommendation).toBe("likely_owner");

    // Claimant cannot approve their own claim!
    await expect(
      orchestrateClaimDecision({
        claimId: claim.id,
        actorId: "user_owner",
        action: "approve",
        storage,
      })
    ).rejects.toThrow(WorkflowError);

    // Finder approves claim -> handover instructions unlocked
    const approved = await orchestrateClaimDecision({
      claimId: claim.id,
      actorId: "user_finder",
      action: "approve",
      storage,
    });
    expect(approved.claim.status).toBe("approved");
    expect(approved.claim.handoverInstructions).toContain("Security Desk");

    // Finder marks item recovered
    const recovered = await orchestrateClaimDecision({
      claimId: claim.id,
      actorId: "user_finder",
      action: "recover",
      storage,
    });
    expect(recovered.claim.status).toBe("recovered");

    // Duplicate recovery is prevented
    await expect(
      orchestrateClaimDecision({
        claimId: claim.id,
        actorId: "user_finder",
        action: "recover",
        storage,
      })
    ).rejects.toThrow(WorkflowError);

    // Verify notifications & real agent events were recorded
    const ownerNotifs = await storage.listNotificationsForUser("user_owner");
    const finderNotifs = await storage.listNotificationsForUser("user_finder");
    expect(ownerNotifs.some((n) => n.type === "potential_match")).toBe(true);
    expect(ownerNotifs.some((n) => n.type === "claim_approved")).toBe(true);
    expect(ownerNotifs.some((n) => n.type === "item_recovered")).toBe(true);
    expect(finderNotifs.some((n) => n.type === "claim_submitted")).toBe(true);

    const events = await storage.listAgentEvents(50);
    expect(events.length).toBeGreaterThanOrEqual(8);
  });

  it("recalculates existing match with image comparison on retry without duplicates and normalizes headphone sensitivity", async () => {
    const validPngB64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");

    await storage.saveImage({
      id: "img_lost_hp",
      ownerId: "user_owner",
      reportId: "rep_lost_hp",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPngB64,
      isSensitive: false,
      createdAt: new Date().toISOString(),
    });
    await storage.saveImage({
      id: "img_found_hp",
      ownerId: "user_finder",
      reportId: "rep_found_hp",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPngB64,
      isSensitive: true, // stale false positive
      createdAt: new Date().toISOString(),
    });

    const lostHp: ReportRecord = {
      id: "rep_lost_hp",
      userId: "user_owner",
      type: "lost",
      itemName: "Sony Wireless Headphones",
      category: "electronics",
      description: "Black Sony wireless headphones lost near library study tables",
      color: "Black",
      brand: "Sony",
      location: "Main Library",
      eventDateTime: "2026-12-10T09:00:00.000Z",
      additionalInfo: "",
      privateCharacteristics: "",
      handoverInstructions: "",
      isSensitiveDocument: false,
      imageId: "img_lost_hp",
      imageMimeType: "image/png",
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const foundHp: ReportRecord = {
      id: "rep_found_hp",
      userId: "user_finder",
      type: "found",
      itemName: "Black Sony Headphones",
      category: "electronics",
      description: "Found black Sony wireless headphones on library study table",
      color: "Black",
      brand: "Sony",
      location: "Main Library",
      eventDateTime: "2026-12-10T10:00:00.000Z",
      additionalInfo: "",
      privateCharacteristics: "Scratch inside left earcup",
      handoverInstructions: "Main Library Security Desk",
      isSensitiveDocument: true, // false positive on electronics
      imageId: "img_found_hp",
      imageMimeType: "image/png",
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await storage.createReport(lostHp);

    // Phase 1: submit lost report, then found report while Gemini is unavailable
    const offlineGemini = new GeminiProvider({ apiKey: "" });
    await orchestrateNewReport({ report: lostHp, storage, gemini: offlineGemini });

    await storage.createReport(foundHp);
    const initialFound = await orchestrateNewReport({
      report: foundHp,
      storage,
      gemini: offlineGemini,
    });
    expect(initialFound.matches).toHaveLength(1);
    expect(initialFound.matches[0].imageComparisonStatus).toBe("ai_unavailable");
    expect(initialFound.matches[0].factorScores.image).toBeNull();

    // Phase 2: retry with working Gemini multimodal client
    const workingClient: GeminiClientLike = {
      interactions: {
        async create(params) {
          const text = JSON.stringify(params.input);
          if (text.includes("Compare these two lost-and-found photos")) {
            return {
              output_text: JSON.stringify({
                similarityScore: 0.91,
                matchingVisualCues: ["matte black over-ear design", "Sony logo"],
                differences: [],
                rationale: "Both photos show identical black Sony over-ear headphones.",
              }),
            };
          }
          return {
            output_text: JSON.stringify({
              normalizedCategory: "electronics",
              objectType: "headphones",
              primaryColors: ["black"],
              brand: "Sony",
              material: "plastic",
              distinguishingCues: ["over-ear"],
              suggestedSensitive: false,
              summary: "Black Sony wireless over-ear headphones.",
            }),
          };
        },
      },
    };
    const onlineGemini = new GeminiProvider({
      apiKey: "valid-key",
      client: workingClient,
    });

    const retryRes = await orchestrateRetryAnalysis({
      reportId: foundHp.id,
      actorId: "user_finder",
      storage,
      gemini: onlineGemini,
    });

    // Sensitivity corrected on both report & image
    expect(retryRes.report.isSensitiveDocument).toBe(false);
    expect((await storage.getImageById("img_found_hp"))?.isSensitive).toBe(false);

    // Existing match updated in place with image similarity, zero duplicate matches or notifications
    expect(retryRes.matches).toHaveLength(0);
    expect(retryRes.updatedMatches).toHaveLength(1);
    const matches = await storage.listAllMatches();
    expect(matches).toHaveLength(1);
    expect(matches[0].aiVisualComparisonUsed).toBe(true);
    expect(matches[0].imageComparisonStatus).toBe("completed");
    expect(matches[0].factorScores.image).toBe(0.91);
    expect(matches[0].factorScores.weightedBaseScore).toBeDefined();

    const ownerNotifs = await storage.listNotificationsForUser("user_owner");
    expect(ownerNotifs.filter((n) => n.type === "potential_match")).toHaveLength(1);
  });
});
