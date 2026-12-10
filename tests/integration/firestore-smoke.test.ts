import { describe, expect, it } from "vitest";
import {
  orchestrateClaimDecision,
  orchestrateInitiateClaim,
  orchestrateNewReport,
  orchestrateSubmitVerificationAnswers,
} from "@/lib/agents/coordinator";
import { GeminiProvider } from "@/lib/ai/gemini";
import { optimizeImageForStorage } from "@/lib/ai/image-optimizer";
import { FirestoreStorageAdapter } from "@/lib/storage/firestore-adapter";
import type { ReportRecord } from "@/lib/types";

const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || "";
const runLive = Boolean(projectId && process.env.RUN_LIVE_FIRESTORE_TEST === "true");

describe("Firestore live persistence & full recovery smoke tests", () => {
  it.skipIf(!runLive)(
    "persists reports, inline compressed images (< 1 MiB), matches, claims, notifications, and agent events across fresh adapter instances",
    async () => {
      const adapter = new FirestoreStorageAdapter(projectId);
      const ping = await adapter.ping();
      expect(ping.ok).toBe(true);

      const suffix = Date.now().toString();
      const lostId = `rep_smoke_lost_${suffix}`;
      const foundId = `rep_smoke_found_${suffix}`;
      const imageId = `img_smoke_${suffix}`;
      const ownerId = `smoke_owner_${suffix}`;
      const finderId = `smoke_finder_${suffix}`;
      const validPng = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]).toString("base64");

      const offlineGemini = new GeminiProvider({ apiKey: "" });

      try {
        const opt = await optimizeImageForStorage(validPng, "image/png");
        await adapter.saveImage({
          id: imageId,
          ownerId: finderId,
          reportId: foundId,
          mimeType: opt.mimeType,
          sizeBytes: opt.optimizedBytes,
          dataBase64: opt.dataBase64,
          isSensitive: false,
          createdAt: new Date().toISOString(),
        });

        const lostReport: ReportRecord = {
          id: lostId,
          userId: ownerId,
          isDemo: true,
          type: "lost",
          itemName: `Smoke Leather Wallet ${suffix}`,
          category: "wallets_bags",
          description: "Brown leather wallet lost in Engineering Atrium",
          color: "Brown",
          brand: "Fossil",
          location: "Engineering Atrium",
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

        const foundReport: ReportRecord = {
          ...lostReport,
          id: foundId,
          userId: finderId,
          type: "found",
          imageId,
          imageMimeType: opt.mimeType,
          privateCharacteristics: "Gold library card and brass locker key inside zipper slot",
          handoverInstructions: "Engineering Front Desk",
        };

        await adapter.createReport(lostReport);
        await orchestrateNewReport({
          report: lostReport,
          storage: adapter,
          gemini: offlineGemini,
        });

        await adapter.createReport(foundReport);
        const foundRes = await orchestrateNewReport({
          report: foundReport,
          storage: adapter,
          gemini: offlineGemini,
        });
        expect(foundRes.matches.length).toBeGreaterThanOrEqual(1);
        const match = foundRes.matches[0];

        // Simulate app restart with fresh adapter instance
        const freshAdapter = new FirestoreStorageAdapter(projectId);
        const fetchedReport = await freshAdapter.getReportById(foundId);
        const fetchedImage = await freshAdapter.getImageById(imageId);
        expect(fetchedReport?.itemName).toContain("Smoke Leather Wallet");
        expect(fetchedImage?.dataBase64).toBe(validPng);

        // Complete verification -> approval -> recovery on Firestore
        const { claim } = await orchestrateInitiateClaim({
          matchId: match.id,
          claimantId: ownerId,
          storage: freshAdapter,
          gemini: offlineGemini,
        });

        await orchestrateSubmitVerificationAnswers({
          claimId: claim.id,
          claimantId: ownerId,
          answers: claim.questions.map((q) => ({
            questionId: q.id,
            answer: "Gold library card and brass locker key inside zipper slot",
          })),
          storage: freshAdapter,
          gemini: offlineGemini,
        });

        await orchestrateClaimDecision({
          claimId: claim.id,
          actorId: finderId,
          action: "approve",
          storage: freshAdapter,
        });

        const recovered = await orchestrateClaimDecision({
          claimId: claim.id,
          actorId: finderId,
          action: "recover",
          storage: freshAdapter,
        });
        expect(recovered.claim.status).toBe("recovered");

        const ownerNotifs = await freshAdapter.listNotificationsForUser(ownerId);
        expect(ownerNotifs.some((n) => n.type === "item_recovered")).toBe(true);

        // Oversized inline image (> 680 KB raw) is rejected safely
        const oversizedB64 = Buffer.alloc(750 * 1024, 1).toString("base64");
        await expect(
          freshAdapter.saveImage({
            id: `img_big_${suffix}`,
            ownerId: finderId,
            reportId: foundId,
            mimeType: "image/png",
            sizeBytes: 750 * 1024,
            dataBase64: oversizedB64,
            isSensitive: false,
            createdAt: new Date().toISOString(),
          })
        ).rejects.toThrow();
      } finally {
        await adapter.deleteImage(imageId).catch(() => {});
        await adapter.deleteMatchesByReportId(lostId).catch(() => {});
        await adapter.deleteMatchesByReportId(foundId).catch(() => {});
        await adapter.deleteReport(lostId).catch(() => {});
        await adapter.deleteReport(foundId).catch(() => {});
      }
    },
    45000
  );
});
