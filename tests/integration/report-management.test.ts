import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  orchestrateClaimDecision,
  orchestrateDeleteReport,
  orchestrateInitiateClaim,
  orchestrateNewReport,
  orchestrateSubmitVerificationAnswers,
  orchestrateUpdateReport,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { GeminiProvider } from "@/lib/ai/gemini";
import { LocalJsonStorageAdapter } from "@/lib/storage/local-adapter";
import type { ReportRecord } from "@/lib/types";

describe("My Reports Management, Demo Isolation, and Conflicting Claim Guards", () => {
  let tmpDir: string;
  let storage: LocalJsonStorageAdapter;
  const offlineGemini = new GeminiProvider({ apiKey: "" });

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "findback-mgmt-"));
    storage = new LocalJsonStorageAdapter(path.join(tmpDir, "db.json"));

    await storage.createUser({
      id: "user_real_1",
      email: "real1@campus.edu",
      name: "Real User 1",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "user_real_2",
      email: "real2@campus.edu",
      name: "Real User 2",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "user_demo_1",
      email: "demo1@campus.edu",
      name: "Demo User",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: true,
      createdAt: new Date().toISOString(),
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("isolates demo reports from real user reports during matching", async () => {
    const realLost: ReportRecord = {
      id: "rep_real_lost",
      userId: "user_real_1",
      isDemo: false,
      type: "lost",
      itemName: "Silver MacBook Pro",
      category: "electronics",
      description: "Silver 14-inch MacBook Pro lost in Main Library",
      color: "Silver",
      brand: "Apple",
      location: "Main Library",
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await storage.createReport(realLost);
    await orchestrateNewReport({ report: realLost, storage, gemini: offlineGemini });

    const demoFound: ReportRecord = {
      ...realLost,
      id: "rep_demo_found",
      userId: "user_demo_1",
      isDemo: true,
      type: "found",
      privateCharacteristics: "Blue sticker on lid",
      handoverInstructions: "Demo desk",
    };
    await storage.createReport(demoFound);
    const res = await orchestrateNewReport({
      report: demoFound,
      storage,
      gemini: offlineGemini,
    });

    expect(res.matches).toHaveLength(0);
  });

  it("supports authorized edit, image replacement/removal, match recalculation, and deletion cleanup while blocking unauthorized users", async () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");

    await storage.saveImage({
      id: "img_1",
      ownerId: "user_real_1",
      reportId: "rep_1",
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPng,
      isSensitive: false,
      createdAt: new Date().toISOString(),
    });

    const lost: ReportRecord = {
      id: "rep_1",
      userId: "user_real_1",
      isDemo: false,
      type: "lost",
      itemName: "Blue Water Bottle",
      category: "other",
      description: "Hydro Flask blue insulated bottle lost in Student Union",
      color: "Blue",
      brand: "Hydro Flask",
      location: "Student Union",
      eventDateTime: "2026-12-10T09:00:00.000Z",
      additionalInfo: "",
      privateCharacteristics: "",
      handoverInstructions: "",
      isSensitiveDocument: false,
      imageId: "img_1",
      imageMimeType: "image/png",
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await storage.createReport(lost);
    await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });

    const found: ReportRecord = {
      ...lost,
      id: "rep_2",
      userId: "user_real_2",
      type: "found",
      imageId: null,
      imageMimeType: null,
      privateCharacteristics: "Dented bottom edge and ski sticker",
      handoverInstructions: "Union Desk",
    };
    await storage.createReport(found);
    const foundRes = await orchestrateNewReport({
      report: found,
      storage,
      gemini: offlineGemini,
    });
    expect(foundRes.matches).toHaveLength(1);

    // Unauthorized edit & delete rejected
    await expect(
      orchestrateUpdateReport({
        reportId: lost.id,
        actorId: "user_real_2",
        action: "edit",
        patch: { color: "Red" },
        storage,
        gemini: offlineGemini,
      })
    ).rejects.toThrow(WorkflowError);

    await expect(
      orchestrateDeleteReport({
        reportId: lost.id,
        actorId: "user_real_2",
        storage,
      })
    ).rejects.toThrow(WorkflowError);

    // Authorized edit + remove image recalculates match without duplicate
    const edited = await orchestrateUpdateReport({
      reportId: lost.id,
      actorId: "user_real_1",
      action: "edit",
      patch: { location: "Student Union 2nd Floor" },
      imageAction: "remove",
      storage,
      gemini: offlineGemini,
    });
    expect(edited.report.imageId).toBeNull();
    expect(await storage.getImageById("img_1")).toBeNull();
    expect(await storage.listAllMatches()).toHaveLength(1);

    // Authorized delete cleans up report & linked matches while preserving audit history
    const delRes = await orchestrateDeleteReport({
      reportId: lost.id,
      actorId: "user_real_1",
      storage,
    });
    expect(delRes.deletedMatches).toBe(1);
    expect(await storage.getReportById(lost.id)).toBeNull();
    expect(await storage.listAllMatches()).toHaveLength(0);
    const events = await storage.listAgentEvents(20);
    expect(events.some((e) => e.action === "report_deleted")).toBe(true);
  });

  it("prevents conflicting claims on an already approved found item and uses safe withdrawal for active claims", async () => {
    const found: ReportRecord = {
      id: "rep_found_shared",
      userId: "user_real_2",
      isDemo: false,
      type: "found",
      itemName: "Black Herschel Wallet",
      category: "wallets_bags",
      description: "Found black Herschel wallet in Main Library",
      color: "Black",
      brand: "Herschel",
      location: "Main Library",
      eventDateTime: "2026-12-10T10:00:00.000Z",
      additionalInfo: "",
      privateCharacteristics: "Blue library card and silver key inside coin slot",
      handoverInstructions: "Library Desk",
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
    const lostA: ReportRecord = {
      ...found,
      id: "rep_lost_a",
      userId: "user_real_1",
      type: "lost",
      privateCharacteristics: "",
      handoverInstructions: "",
    };
    const lostB: ReportRecord = {
      ...lostA,
      id: "rep_lost_b",
      userId: "user_demo_1",
      isDemo: false, // force same cohort to simulate second claimant
    };

    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lostA);
    const resA = await orchestrateNewReport({
      report: lostA,
      storage,
      gemini: offlineGemini,
    });
    await storage.createReport(lostB);
    const resB = await orchestrateNewReport({
      report: lostB,
      storage,
      gemini: offlineGemini,
    });

    const { claim: claimA } = await orchestrateInitiateClaim({
      matchId: resA.matches[0].id,
      claimantId: "user_real_1",
      storage,
      gemini: offlineGemini,
    });

    // Cannot hard-delete while claim is active
    await expect(
      orchestrateDeleteReport({ reportId: lostA.id, actorId: "user_real_1", storage })
    ).rejects.toThrow(WorkflowError);

    // Submit verification answers (transitions claim & reports to claim_review)
    await orchestrateSubmitVerificationAnswers({
      claimId: claimA.id,
      claimantId: "user_real_1",
      answers: claimA.questions.map((q) => ({
        questionId: q.id,
        answer: "Blue library card and silver key inside coin slot",
      })),
      storage,
      gemini: offlineGemini,
    });
    await orchestrateClaimDecision({
      claimId: claimA.id,
      actorId: "user_real_2",
      action: "approve",
      storage,
    });

    // Conflicting claim B on the same found item must be blocked
    await expect(
      orchestrateInitiateClaim({
        matchId: resB.matches[0].id,
        claimantId: "user_demo_1",
        storage,
        gemini: offlineGemini,
      })
    ).rejects.toThrow(WorkflowError);

    // Approved report cannot be deleted; can be archived safely
    const archRes = await orchestrateUpdateReport({
      reportId: lostA.id,
      actorId: "user_real_1",
      action: "archive",
      storage,
    });
    expect(archRes.report.isArchived).toBe(true);
  });
});
