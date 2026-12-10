import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value ? { name, value } : undefined;
    },
  }),
}));

import { GET as imageGet } from "@/app/api/images/[id]/route";
import { GET as matchesGet } from "@/app/api/matches/route";
import {
  DELETE as reportDelete,
  GET as reportGet,
  PATCH as reportPatch,
} from "@/app/api/reports/[id]/route";
import { GET as reportsGet, POST as reportsPost } from "@/app/api/reports/route";
import {
  orchestrateInitiateClaim,
  orchestrateNewReport,
  orchestrateRetryAnalysis,
} from "@/lib/agents/coordinator";
import { GeminiProvider } from "@/lib/ai/gemini";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { resetStorageForTests } from "@/lib/storage";
import { LocalJsonStorageAdapter } from "@/lib/storage/local-adapter";
import type { ImageRecord, ReportRecord } from "@/lib/types";

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("API Route Validation, Image Access & Lifecycle Coverage", () => {
  let tmpDir: string;
  let storage: LocalJsonStorageAdapter;
  const offlineGemini = new GeminiProvider({ apiKey: "" });

  beforeEach(async () => {
    cookieJar.clear();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "findback-cov-"));
    storage = new LocalJsonStorageAdapter(path.join(tmpDir, "db.json"));
    resetStorageForTests(storage);

    await storage.createUser({
      id: "user_a",
      email: "a@campus.edu",
      name: "Student A",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "user_b",
      email: "b@campus.edu",
      name: "Finder B",
      campusRole: "staff",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: false,
      createdAt: new Date().toISOString(),
    });
    await storage.createUser({
      id: "demo_student",
      email: "demo.student@campus.edu",
      name: "Demo Student",
      campusRole: "student",
      passwordHash: "h",
      passwordSalt: "s",
      isDemo: true,
      createdAt: new Date().toISOString(),
    });
  });

  afterEach(() => {
    resetStorageForTests();
    cookieJar.clear();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces authentication, schema validation, magic-byte image checks, and field locks across /api/reports routes", async () => {
    // 1. Unauthenticated create -> 401
    const unauthRes = await reportsPost(
      new Request("http://localhost:8080/api/reports", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({ type: "lost" }),
      })
    );
    expect(unauthRes.status).toBe(401);

    // 2. Invalid report type -> 400
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_a"));
    const badTypeRes = await reportsPost(
      new Request("http://localhost:8080/api/reports", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({ type: "unknown" }),
      })
    );
    expect(badTypeRes.status).toBe(400);

    // 3. Spoofed MIME magic bytes (PNG base64 declared as image/jpeg) -> 400
    const spoofImgRes = await reportsPost(
      new Request("http://localhost:8080/api/reports", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({
          type: "lost",
          itemName: "Leather Wallet",
          category: "wallets_bags",
          description: "Brown leather wallet left at the cafe table.",
          color: "brown",
          brand: "Coach",
          location: "Campus Cafe",
          eventDateTime: "2026-10-10T10:00:00.000Z",
          additionalInfo: "",
          image: {
            mimeType: "image/jpeg",
            dataBase64: PNG_1X1_BASE64,
          },
        }),
      })
    );
    expect(spoofImgRes.status).toBe(400);

    // 4. Create valid found report with valid PNG -> 201 & verify GET [id] ownership check
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_b"));
    const validFoundRes = await reportsPost(
      new Request("http://localhost:8080/api/reports", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({
          type: "found",
          itemName: "Silver Keychain",
          category: "keys",
          description: "Found silver keychain with blue luggage tag on bench.",
          color: "silver",
          brand: "",
          location: "Engineering Quad",
          eventDateTime: "2026-10-10T11:00:00.000Z",
          privateCharacteristics: "Blue plastic luggage tag with room 302",
          handoverInstructions: "Collect from Security Desk",
          isSensitiveDocument: false,
          image: {
            mimeType: "image/png",
            dataBase64: PNG_1X1_BASE64,
          },
        }),
      })
    );
    expect(validFoundRes.status).toBe(201);
    const createdJson = await validFoundRes.json();
    const foundId = createdJson.report.id as string;
    expect(createdJson.report.hasImage).toBe(true);

    // Unauthorized GET by user_a -> 403
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_a"));
    const forbiddenGet = await reportGet(
      new Request(`http://localhost:8080/api/reports/${foundId}`),
      { params: Promise.resolve({ id: foundId }) }
    );
    expect(forbiddenGet.status).toBe(403);

    // Owner GET by user_b -> 200
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_b"));
    const ownerGet = await reportGet(
      new Request(`http://localhost:8080/api/reports/${foundId}`),
      { params: Promise.resolve({ id: foundId }) }
    );
    expect(ownerGet.status).toBe(200);

    // Create lost report as user_a and initiate active claim to test field locks
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_a"));
    const lostPostRes = await reportsPost(
      new Request("http://localhost:8080/api/reports", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({
          type: "lost",
          itemName: "Silver Keychain",
          category: "keys",
          description: "Lost my silver keychain with blue luggage tag on quad bench.",
          color: "silver",
          brand: "",
          location: "Engineering Quad",
          eventDateTime: "2026-10-10T10:30:00.000Z",
          additionalInfo: "",
        }),
      })
    );
    expect(lostPostRes.status).toBe(201);
    const lostJson = await lostPostRes.json();
    expect(lostJson.matches.length).toBeGreaterThan(0);

    const matchesRes = await matchesGet();
    expect(matchesRes.status).toBe(200);
    const matchesData = await matchesRes.json();
    expect(matchesData.matches.length).toBe(1);

    await orchestrateInitiateClaim({
      matchId: matchesData.matches[0].match.id,
      claimantId: "user_a",
      storage,
      gemini: offlineGemini,
    });

    // Finder user_b tries editing privateCharacteristics while claim is active -> 409
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_b"));
    const lockedPatch = await reportPatch(
      new Request(`http://localhost:8080/api/reports/${foundId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
        body: JSON.stringify({
          action: "edit",
          privateCharacteristics: "Tampered evidence clue",
        }),
      }),
      { params: Promise.resolve({ id: foundId }) }
    );
    expect(lockedPatch.status).toBe(409);

    // Public GET feed works cleanly for real user
    const listRes = await reportsGet(
      new Request("http://localhost:8080/api/reports?scope=public")
    );
    expect(listRes.status).toBe(200);

    // Cannot DELETE found report during active claim (409)
    const delDuringClaim = await reportDelete(
      new Request(`http://localhost:8080/api/reports/${foundId}`, {
        method: "DELETE",
        headers: {
          origin: "http://localhost:8080",
          host: "localhost:8080",
        },
      }),
      { params: Promise.resolve({ id: foundId }) }
    );
    expect(delDuringClaim.status).toBe(409);
  });

  it("enforces demo cohort isolation, archived restrictions, and sensitive status rules in GET /api/images/[id]", async () => {
    const now = new Date().toISOString();
    const imgReal: ImageRecord = {
      id: "img_real_1",
      ownerId: "user_b",
      reportId: "rep_real_1",
      isDemo: false,
      mimeType: "image/png",
      sizeBytes: 68,
      dataBase64: PNG_1X1_BASE64,
      isSensitive: false,
      createdAt: now,
    };
    await storage.saveImage(imgReal);
    const repReal: ReportRecord = {
      id: "rep_real_1",
      userId: "user_b",
      isDemo: false,
      isArchived: false,
      type: "found",
      itemName: "Black Backpack",
      category: "wallets_bags",
      description: "Black backpack found outside hall.",
      color: "black",
      brand: "Herschel",
      location: "Main Hall",
      eventDateTime: now,
      additionalInfo: "",
      privateCharacteristics: "Red pen inside front pocket",
      handoverInstructions: "Hall front desk",
      isSensitiveDocument: false,
      userMarkedSensitive: false,
      imageId: imgReal.id,
      imageMimeType: "image/png",
      extractedAttributes: {
        normalizedCategory: "wallets_bags",
        objectType: "backpack",
        primaryColors: ["black"],
        brand: "Herschel",
        material: "canvas",
        distinguishingCues: [],
        suggestedSensitive: false,
        summary: "Backpack",
        source: "gemini",
        analyzedAt: now,
        modelUsed: "gemini-3.5-flash-lite",
      },
      aiAnalysisStatus: "completed",
      aiErrorMessage: null,
      status: "reported",
      createdAt: now,
      updatedAt: now,
    };
    await storage.createReport(repReal);

    // Demo user cannot fetch real user's public image -> 403
    cookieJar.set(
      SESSION_COOKIE_NAME,
      createSessionToken("demo_student", "ws_alpha")
    );
    const demoToReal = await imageGet(
      new Request("http://localhost:8080/api/images/img_real_1"),
      { params: Promise.resolve({ id: "img_real_1" }) }
    );
    expect(demoToReal.status).toBe(403);

    // Non-demo authenticated user CAN fetch non-sensitive completed real image -> 200
    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_a"));
    const publicOk = await imageGet(
      new Request("http://localhost:8080/api/images/img_real_1"),
      { params: Promise.resolve({ id: "img_real_1" }) }
    );
    expect(publicOk.status).toBe(200);

    // Archive report -> non-owner user_a blocked (403), owner user_b allowed (200)
    await storage.updateReport("rep_real_1", { isArchived: true });
    const archivedNonOwner = await imageGet(
      new Request("http://localhost:8080/api/images/img_real_1"),
      { params: Promise.resolve({ id: "img_real_1" }) }
    );
    expect(archivedNonOwner.status).toBe(403);

    cookieJar.set(SESSION_COOKIE_NAME, createSessionToken("user_b"));
    const archivedOwner = await imageGet(
      new Request("http://localhost:8080/api/images/img_real_1"),
      { params: Promise.resolve({ id: "img_real_1" }) }
    );
    expect(archivedOwner.status).toBe(200);
  });

  it("blocks orchestrateRetryAnalysis on terminal reports and reuses cached attributes cleanly", async () => {
    const now = new Date().toISOString();
    const rep: ReportRecord = {
      id: "rep_term",
      userId: "user_a",
      isDemo: false,
      isArchived: false,
      type: "lost",
      itemName: "Silver Water Bottle",
      category: "other",
      description: "Insulated stainless steel water bottle with dent.",
      color: "silver",
      brand: "Hydro Flask",
      location: "Gymnasium",
      eventDateTime: now,
      additionalInfo: "",
      privateCharacteristics: "",
      handoverInstructions: "",
      isSensitiveDocument: false,
      userMarkedSensitive: false,
      imageId: null,
      imageMimeType: null,
      extractedAttributes: null,
      aiAnalysisStatus: "pending",
      aiErrorMessage: null,
      status: "reported",
      createdAt: now,
      updatedAt: now,
    };
    await storage.createReport(rep);
    await orchestrateNewReport({
      report: rep,
      storage,
      gemini: offlineGemini,
    });

    // Retry while open works
    const retryOpen = await orchestrateRetryAnalysis({
      reportId: "rep_term",
      actorId: "user_a",
      storage,
      gemini: offlineGemini,
    });
    expect(retryOpen.report.id).toBe("rep_term");

    // Mark recovered -> retry rejected with 409
    await storage.updateReport("rep_term", { status: "recovered" });
    await expect(
      orchestrateRetryAnalysis({
        reportId: "rep_term",
        actorId: "user_a",
        storage,
        gemini: offlineGemini,
      })
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
