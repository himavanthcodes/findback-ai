import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value ? { name, value } : undefined;
    },
  }),
}));

import { GET as agentsEventsGet } from "@/app/api/agents/events/route";
import { POST as decisionPost } from "@/app/api/claims/[id]/decision/route";
import { POST as verifyPost } from "@/app/api/claims/[id]/verify/route";
import { GET as claimsGet } from "@/app/api/claims/route";
import { GET as healthGet } from "@/app/api/health/route";
import { GET as imageGet } from "@/app/api/images/[id]/route";
import { POST as initiateClaimPost } from "@/app/api/matches/[id]/claim/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { orchestrateNewReport } from "@/lib/agents/coordinator";
import { GeminiProvider } from "@/lib/ai/gemini";
import { resetStorageForTests } from "@/lib/storage";
import { LocalJsonStorageAdapter } from "@/lib/storage/local-adapter";
import type { ReportRecord } from "@/lib/types";

describe("API Route Privacy, Health & Telemetry Regression Tests", () => {
  let tmpDir: string;
  let storage: LocalJsonStorageAdapter;
  const offlineGemini = new GeminiProvider({ apiKey: "" });

  beforeEach(async () => {
    cookieJar.clear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "findback-api-"));
    storage = new LocalJsonStorageAdapter(path.join(tmpDir, "db.json"));
    resetStorageForTests(storage);

    await storage.createUser({
      id: "user_claimant",
      email: "claimant@campus.edu",
      name: "Claimant",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "user_finder",
      email: "finder@campus.edu",
      name: "Finder",
      campusRole: "staff",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
  });

  afterEach(() => {
    resetStorageForTests();
    cookieJar.clear();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("health endpoint enforces unverified/live/authenticated diagnostics separation", async () => {
    const liveRes = await healthGet(new Request("http://localhost:8080/api/health?probe=live"));
    expect(liveRes.status).toBe(200);
    const liveJson = await liveRes.json();
    expect(liveJson.probe).toBe("live");

    const readyRes = await healthGet(new Request("http://localhost:8080/api/health"));
    expect(readyRes.status).toBe(200);
    const readyJson = await readyRes.json();
    expect(readyJson.gemini.generationReady).toBe(false);
    expect(["unconfigured", "configured_unverified"]).toContain(
      readyJson.gemini.verificationState
    );

    const unauthAiRes = await healthGet(
      new Request("http://localhost:8080/api/health?checkAi=true")
    );
    expect(unauthAiRes.status).toBe(401);
  });

  it("redacts evaluation internals across all 4 claim API routes and anonymizes public telemetry", async () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");

    await storage.saveImage({
      id: "img_id_secret",
      ownerId: "user_finder",
      reportId: "rep_f_api",
      isDemo: false,
      mimeType: "image/png",
      sizeBytes: 12,
      dataBase64: validPng,
      isSensitive: true,
      createdAt: new Date().toISOString(),
    });

    const found: ReportRecord = {
      id: "rep_f_api",
      userId: "user_finder",
      isDemo: false,
      isArchived: false,
      type: "found",
      itemName: "Campus ID Card",
      category: "id_cards_documents",
      description: "Found campus student ID card near Science Hall",
      color: "White",
      brand: "University",
      location: "Science Hall",
      eventDateTime: "2026-12-10T10:00:00.000Z",
      additionalInfo: "",
      privateCharacteristics: "Blue lanyard with metal key tag 42B",
      handoverInstructions: "Science Hall Front Desk",
      isSensitiveDocument: true,
      userMarkedSensitive: true,
      imageId: "img_id_secret",
      imageMimeType: "image/png",
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const lost: ReportRecord = {
      ...found,
      id: "rep_l_api",
      userId: "user_claimant",
      type: "lost",
      privateCharacteristics: "",
      handoverInstructions: "",
      imageId: null,
      imageMimeType: null,
    };

    await storage.createReport(found);
    await orchestrateNewReport({ report: found, storage, gemini: offlineGemini });
    await storage.createReport(lost);
    const lRes = await orchestrateNewReport({ report: lost, storage, gemini: offlineGemini });
    const matchId = lRes.matches[0].id;

    // 1. Unauthenticated /api/agents/events strips item names & IDs
    const anonTelemetryRes = await agentsEventsGet(
      new Request("http://localhost:8080/api/agents/events")
    );
    expect(anonTelemetryRes.status).toBe(200);
    const anonTelemetry = await anonTelemetryRes.json();
    expect(anonTelemetry.authenticated).toBe(false);
    expect(anonTelemetry.events.length).toBeGreaterThan(0);
    for (const evt of anonTelemetry.events) {
      expect(evt.summary).not.toContain("Campus ID Card");
      expect(evt.relatedReportId).toBeUndefined();
    }

    // 2. Unauthenticated image access to sensitive card rejected (401)
    const anonImgRes = await imageGet(
      new Request("http://localhost:8080/api/images/img_id_secret"),
      { params: Promise.resolve({ id: "img_id_secret" }) }
    );
    expect(anonImgRes.status).toBe(401);

    // 3. Sign in as claimant -> initiate claim, verify answers, check NO evaluation/handover leaks
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_claimant"));
    const initRes = await initiateClaimPost(
      new Request(`http://localhost:8080/api/matches/${matchId}/claim`, {
        method: "POST",
        headers: { origin: "http://localhost:8080", host: "localhost:8080" },
      }),
      { params: Promise.resolve({ id: matchId }) }
    );
    expect(initRes.status).toBe(201);
    const initJson = await initRes.json();
    expect(initJson.claim.evaluation).toBeNull();
    expect(initJson.claim.handoverInstructions).toBeNull();

    const verifyRes = await verifyPost(
      new Request(`http://localhost:8080/api/claims/${initJson.claim.id}/verify`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({
          answers: initJson.claim.questions.map((q: { id: string }) => ({
            questionId: q.id,
            answer: "Blue lanyard with metal key tag 42B",
          })),
        }),
      }),
      { params: Promise.resolve({ id: initJson.claim.id }) }
    );
    expect(verifyRes.status).toBe(200);
    const verifyJson = await verifyRes.json();
    expect(verifyJson.claim.evaluation).toBeNull();
    expect(verifyJson.claim.handoverInstructions).toBeNull();

    const listClaimantRes = await claimsGet();
    const listClaimantJson = await listClaimantRes.json();
    expect(listClaimantJson.claims[0].claim.evaluation).toBeNull();
    expect(listClaimantJson.claims[0].claim.handoverInstructions).toBeNull();

    // Claimant cannot view sensitive image before approval (403)
    const claimantImgBefore = await imageGet(
      new Request("http://localhost:8080/api/images/img_id_secret"),
      { params: Promise.resolve({ id: "img_id_secret" }) }
    );
    expect(claimantImgBefore.status).toBe(403);

    // 4. Sign in as finder -> finder DOES see reviewerSummary, approves claim -> claimant unlocks handover
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_finder"));
    const decisionRes = await decisionPost(
      new Request(`http://localhost:8080/api/claims/${initJson.claim.id}/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: initJson.claim.id }) }
    );
    expect(decisionRes.status).toBe(200);
    const decisionJson = await decisionRes.json();
    expect(decisionJson.claim.evaluation?.reviewerSummary).toBeDefined();
    expect(decisionJson.claim.handoverInstructions).toBe("Science Hall Front Desk");

    // 5. Approved claimant now sees handoverInstructions & image, still never reviewerSummary
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_claimant"));
    const afterListRes = await claimsGet();
    const afterListJson = await afterListRes.json();
    expect(afterListJson.claims[0].claim.evaluation).toBeNull();
    expect(afterListJson.claims[0].claim.handoverInstructions).toBe(
      "Science Hall Front Desk"
    );

    const claimantImgAfter = await imageGet(
      new Request("http://localhost:8080/api/images/img_id_secret"),
      { params: Promise.resolve({ id: "img_id_secret" }) }
    );
    expect(claimantImgAfter).toBeInstanceOf(NextResponse);
    expect(claimantImgAfter.status).toBe(200);
  });
});
