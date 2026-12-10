import { z } from "zod";
import type { ReportRecord, VerificationQuestion } from "../types";
import { sanitizeUntrustedText } from "../validation";

export const itemExtractionResponseSchema = z.object({
  normalizedCategory: z.enum([
    "electronics",
    "id_cards_documents",
    "wallets_bags",
    "keys",
    "books_stationery",
    "accessories_clothing",
    "other",
  ]),
  objectType: z.string().min(1).max(100),
  primaryColors: z.array(z.string().max(40)).max(5),
  brand: z.string().max(60).nullable(),
  material: z.string().max(60).nullable(),
  distinguishingCues: z.array(z.string().max(120)).max(8),
  suggestedSensitive: z.boolean(),
  summary: z.string().min(3).max(260),
});

export const visualComparisonResponseSchema = z.object({
  similarityScore: z.number().min(0).max(1),
  matchingVisualCues: z.array(z.string().max(120)).max(6),
  differences: z.array(z.string().max(120)).max(6),
  rationale: z.string().min(5).max(300),
});

export const verificationQuestionsResponseSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        prompt: z.string().min(10).max(260),
        focusArea: z.string().min(2).max(60),
      })
    )
    .min(1)
    .max(3),
});

export const verificationEvaluationResponseSchema = z.object({
  recommendation: z.enum(["likely_owner", "uncertain", "mismatch"]),
  confidenceBand: z.enum(["high", "medium", "low"]),
  matchRatio: z.number().min(0).max(1),
  insufficientEvidence: z.boolean().optional(),
  reviewerSummary: z.string().min(5).max(400),
});

export interface ErrorClassification {
  transient: boolean;
  quotaExhausted: boolean;
  rateLimited: boolean;
  modelUnavailable: boolean;
  authFailure: boolean;
  reason: string;
}

export function classifyGeminiError(err: unknown): ErrorClassification {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const status = (err as { status?: number })?.status;

  if (
    status === 401 ||
    status === 403 ||
    lower.includes("api key") ||
    lower.includes("unauthorized") ||
    lower.includes("permission")
  ) {
    return {
      transient: false,
      quotaExhausted: false,
      rateLimited: false,
      modelUnavailable: false,
      authFailure: true,
      reason: "Gemini authentication failed or credentials are invalid.",
    };
  }

  if (
    status === 404 ||
    lower.includes("not found") ||
    (lower.includes("model") && lower.includes("not supported"))
  ) {
    return {
      transient: false,
      quotaExhausted: false,
      rateLimited: false,
      modelUnavailable: true,
      authFailure: false,
      reason: "Requested Gemini model is unavailable.",
    };
  }

  const isDailyQuota =
    lower.includes("per day") ||
    lower.includes("free tier") ||
    lower.includes("quota") ||
    /retry in \d+[hm]/i.test(msg);

  if (status === 429 || lower.includes("rate limit") || isDailyQuota) {
    return {
      transient: !isDailyQuota,
      quotaExhausted: isDailyQuota,
      rateLimited: true,
      modelUnavailable: false,
      authFailure: false,
      reason: isDailyQuota
        ? "Daily Free Tier quota exhausted for model."
        : "Gemini rate limit (429) reached.",
    };
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes("timeout") ||
    lower.includes("abort") ||
    lower.includes("econnreset") ||
    lower.includes("fetch failed")
  ) {
    return {
      transient: true,
      quotaExhausted: false,
      rateLimited: false,
      modelUnavailable: false,
      authFailure: false,
      reason:
        lower.includes("timeout") || lower.includes("abort")
          ? "Gemini request timed out."
          : "Gemini transient server or network error.",
    };
  }

  return {
    transient: false,
    quotaExhausted: false,
    rateLimited: false,
    modelUnavailable: false,
    authFailure: false,
    reason: "Gemini request could not be completed.",
  };
}

export function logSanitizedGeminiError(
  model: string,
  err: unknown,
  latencyMs: number,
  reason: string
): void {
  const status = (err as { status?: number })?.status ?? "none";
  const name = err instanceof Error ? err.name : "UnknownError";
  console.error(
    `[FindBack AI][Gemini] model=${model} status=${status} error=${name} latencyMs=${latencyMs} reason="${reason}"`
  );
}

const SAFE_FOCUS_AREAS = [
  "Distinguishing physical markings",
  "Accessories or contents",
  "Surface wear or customization",
  "Label or interior characteristics",
  "Personal item context",
] as const;

const SAFE_TEMPLATES = [
  "Describe any unique physical markings, stickers, engravings, or surface additions on this item and their exact position.",
  "What specific accessories, attachments, or enclosed contents belong with this item?",
  "Describe any noticeable wear, scratches, or custom details present on this item.",
  "Share any subtle interior labels, tags, or non-public identifying features that distinguish this item.",
  "Provide any additional non-public context about the item's condition or accompanying pieces.",
] as const;

const QUESTION_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "inside",
  "near",
  "item",
  "your",
]);

/**
 * Ensures unique question IDs and guarantees neither prompt nor focusArea
 * leaks protected private evidence tokens to claimants.
 */
export function sanitizeGeneratedQuestions(
  rawQuestions: Array<{ id: string; prompt: string; focusArea: string }>,
  foundReport: ReportRecord
): VerificationQuestion[] {
  const publicWords = new Set(
    `${foundReport.itemName} ${foundReport.description} ${foundReport.color} ${foundReport.brand}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
  );
  const secretWords = new Set(
    foundReport.privateCharacteristics
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !QUESTION_STOP_WORDS.has(w) && !publicWords.has(w))
  );

  const hasLeakedToken = (text: string): boolean => {
    const tokens = text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3);
    return tokens.some((tok) => secretWords.has(tok));
  };

  return rawQuestions.map((q, idx) => {
    const promptLeaks = hasLeakedToken(q.prompt);
    const focusLeaks = hasLeakedToken(q.focusArea);
    const safeFocus = focusLeaks
      ? SAFE_FOCUS_AREAS[idx % SAFE_FOCUS_AREAS.length]
      : sanitizeUntrustedText(q.focusArea, 60) ||
        SAFE_FOCUS_AREAS[idx % SAFE_FOCUS_AREAS.length];

    const safePrompt = promptLeaks
      ? SAFE_TEMPLATES[idx % SAFE_TEMPLATES.length]
      : sanitizeUntrustedText(q.prompt, 260);

    return {
      id: `q_${idx + 1}_${crypto.randomUUID().slice(0, 6)}`,
      prompt: safePrompt,
      focusArea: safeFocus,
    };
  });
}
