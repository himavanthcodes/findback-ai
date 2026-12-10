import type { MatchWeights } from "./types";

export const DEFAULT_MATCH_WEIGHTS: MatchWeights = {
  image: 0.4,
  description: 0.3,
  location: 0.2,
  time: 0.1,
};

export function getAppConfig() {
  const isProd = process.env.NODE_ENV === "production";
  const matchThreshold = Number.parseFloat(process.env.MATCH_THRESHOLD || "0.52");
  const maxVerificationAttempts = Number.parseInt(
    process.env.MAX_VERIFICATION_ATTEMPTS || "3",
    10
  );

  return {
    port: Number.parseInt(process.env.PORT || "8080", 10),
    isProd,
    authSecret:
      process.env.AUTH_SECRET ||
      (isProd ? "" : "findback-local-dev-secret-change-in-production"),
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || "",
    geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
    geminiFallbackModel:
      process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.5-flash-lite",
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID?.trim() || "",
    gcsBucketName: process.env.GCS_BUCKET_NAME?.trim() || "",
    allowLocalStorageInProd: process.env.ALLOW_LOCAL_STORAGE_IN_PROD === "true",
    matchThreshold: Number.isFinite(matchThreshold) ? matchThreshold : 0.52,
    maxVerificationAttempts: Number.isFinite(maxVerificationAttempts)
      ? maxVerificationAttempts
      : 3,
  };
}

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export const MAX_IMAGE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB

export const CATEGORY_LABELS: Record<string, string> = {
  electronics: "Electronics",
  id_cards_documents: "ID Cards & Documents",
  wallets_bags: "Wallets & Bags",
  keys: "Keys & Keychains",
  books_stationery: "Books & Stationery",
  accessories_clothing: "Accessories & Clothing",
  other: "Other Personal Items",
};

export const STATUS_LABELS: Record<string, string> = {
  reported: "Reported",
  potential_match: "Potential Match",
  verification_pending: "Verification Pending",
  claim_review: "Claim Review",
  approved: "Approved",
  recovered: "Recovered",
  rejected: "Rejected",
  cancelled: "Cancelled",
};
