import type { MatchWeights } from "./types";

/**
 * Normalized matching weights summing to 1.00 across all 5 orthogonal signals.
 * Category, brand, and color are consolidated into `attributes` (never double-counted).
 */
export const DEFAULT_MATCH_WEIGHTS: MatchWeights = {
  image: 0.35,
  description: 0.25,
  attributes: 0.15,
  location: 0.15,
  time: 0.1,
};

const WEAK_PLACEHOLDER_SECRETS = new Set([
  "replace-with-secure-random-secret-at-least-32-chars",
  "changeme",
  "secret",
]);

function inferProjectIdFromServiceAccount(raw?: string): string {
  if (!raw?.trim()) return "";
  try {
    const trimmed = raw.trim();
    const jsonText = trimmed.startsWith("{")
      ? trimmed
      : Buffer.from(trimmed, "base64").toString("utf8").trim();
    const parsed = JSON.parse(jsonText) as { project_id?: unknown };
    return typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
  } catch {
    return "";
  }
}

export function getAppConfig() {
  const isProd = process.env.NODE_ENV === "production";
  const matchThreshold = Number.parseFloat(process.env.MATCH_THRESHOLD || "0.52");
  const maxVerificationAttempts = Number.parseInt(
    process.env.MAX_VERIFICATION_ATTEMPTS || "3",
    10
  );

  const rawAuthSecret = process.env.AUTH_SECRET?.trim() || "";
  const isPlaceholder = WEAK_PLACEHOLDER_SECRETS.has(rawAuthSecret);
  const authSecret =
    rawAuthSecret && !isPlaceholder && rawAuthSecret.length >= 24
      ? rawAuthSecret
      : isProd
        ? ""
        : "findback-local-dev-secret-change-in-production";

  const firebaseProjectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    inferProjectIdFromServiceAccount(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);

  return {
    port: Number.parseInt(process.env.PORT || "8080", 10),
    isProd,
    authSecret,
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || "",
    geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite",
    geminiFallbackModel:
      process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.8-flash",
    firebaseProjectId,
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

export const MAX_IMAGE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB upload limit before compression
export const MAX_STORED_IMAGE_BYTES = 680 * 1024; // 680 KB raw (~907 KB base64) to stay safely under Firestore 1 MiB doc limit
export const AGENT_PIPELINE_DEADLINE_MS = 20_000; // Fits safely under Vercel Hobby 30s maxDuration with DB write headroom
export const MAX_AI_VISUAL_COMPARISONS_PER_RUN = 2;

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
