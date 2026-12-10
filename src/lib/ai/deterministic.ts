import type {
  ItemAttributes,
  ItemCategory,
  ReportRecord,
  VerificationEvaluation,
  VerificationQuestion,
} from "../types";

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "is",
  "was",
  "are",
  "it",
  "my",
  "this",
  "that",
  "near",
  "around",
  "item",
  "lost",
  "found",
  "please",
  "very",
  "some",
  "has",
  "have",
  "had",
]);

const KNOWN_COLORS = [
  "black",
  "white",
  "blue",
  "navy",
  "red",
  "green",
  "silver",
  "gray",
  "grey",
  "gold",
  "brown",
  "tan",
  "pink",
  "purple",
  "orange",
  "yellow",
  "beige",
  "maroon",
  "teal",
];

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
}

export function jaccardSimilarity(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const SENSITIVE_DOCUMENT_KEYWORDS = [
  "id card",
  "student id",
  "campus id",
  "passport",
  "driver license",
  "driver's license",
  "driving license",
  "aadhaar",
  "ssn",
  "social security",
  "credit card",
  "debit card",
  "national id",
  "access badge",
  "id badge",
];

export function hasSensitiveDocumentKeywords(text: string): boolean {
  const lower = text.toLowerCase();
  return SENSITIVE_DOCUMENT_KEYWORDS.some((kw) => lower.includes(kw));
}

export function extractAttributesDeterministically(
  report: Pick<
    ReportRecord,
    | "itemName"
    | "category"
    | "description"
    | "color"
    | "brand"
    | "additionalInfo"
  >
): ItemAttributes {
  const combined = `${report.itemName} ${report.description} ${report.color} ${report.brand} ${report.additionalInfo}`.toLowerCase();
  const detectedColors = new Set<string>();
  if (report.color && report.color.toLowerCase() !== "unknown") {
    for (const part of tokenize(report.color)) {
      detectedColors.add(part);
    }
  }
  for (const c of KNOWN_COLORS) {
    if (combined.includes(c)) detectedColors.add(c);
  }

  const suggestedSensitive =
    report.category === "id_cards_documents" ||
    hasSensitiveDocumentKeywords(combined);

  const tokens = tokenize(`${report.itemName} ${report.description}`);
  const cues = Array.from(new Set(tokens)).slice(0, 6);

  return {
    normalizedCategory: report.category,
    objectType: report.itemName.trim().toLowerCase(),
    primaryColors: Array.from(detectedColors),
    brand: report.brand.trim() ? report.brand.trim().toLowerCase() : null,
    material: null,
    distinguishingCues: cues,
    suggestedSensitive,
    summary: `${report.color} ${report.brand ? report.brand + " " : ""}${report.itemName}`.trim(),
    source: "deterministic",
    analyzedAt: new Date().toISOString(),
  };
}

export function areCategoriesCompatible(
  catA: ItemCategory,
  catB: ItemCategory
): boolean {
  if (catA === catB) return true;
  if (catA === "other" || catB === "other") return true;
  // Wallets & ID cards often co-occur (e.g., cardholder vs ID card)
  const compatiblePairs = new Set([
    "id_cards_documents:wallets_bags",
    "wallets_bags:id_cards_documents",
    "electronics:accessories_clothing",
    "accessories_clothing:electronics",
  ]);
  return compatiblePairs.has(`${catA}:${catB}`);
}

export function computeDescriptionSimilarity(
  lost: ReportRecord,
  found: ReportRecord
): number {
  const lostText = [
    lost.itemName,
    lost.description,
    lost.color,
    lost.brand,
    lost.additionalInfo,
    lost.extractedAttributes?.objectType || "",
    ...(lost.extractedAttributes?.distinguishingCues || []),
  ].join(" ");

  const foundText = [
    found.itemName,
    found.description,
    found.color,
    found.brand,
    found.additionalInfo,
    found.extractedAttributes?.objectType || "",
    ...(found.extractedAttributes?.distinguishingCues || []),
  ].join(" ");

  const tokensLost = tokenize(lostText);
  const tokensFound = tokenize(foundText);
  const jaccard = jaccardSimilarity(tokensLost, tokensFound);

  // Title overlap bonus
  const titleSim = jaccardSimilarity(
    tokenize(lost.itemName),
    tokenize(found.itemName)
  );

  return Math.min(1, Number((jaccard * 0.65 + titleSim * 0.35).toFixed(4)));
}

export function computeLocationCompatibility(
  locA: string,
  locB: string
): number {
  const normA = locA.trim().toLowerCase();
  const normB = locB.trim().toLowerCase();
  if (!normA || !normB) return 0.3;
  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.88;

  const tokensA = tokenize(normA);
  const tokensB = tokenize(normB);
  const overlap = jaccardSimilarity(tokensA, tokensB);

  // Check common campus zone aliases
  const zoneGroups = [
    ["library", "reading", "study", "commons", "media"],
    ["cafeteria", "dining", "canteen", "food", "student center", "union"],
    ["engineering", "cs", "computer", "science", "lab", "hall"],
    ["gym", "sports", "stadium", "recreation", "field"],
    ["parking", "lot", "shuttle", "bus", "gate"],
    ["dorm", "hostel", "residence", "hall"],
  ];
  let sameZone = false;
  for (const group of zoneGroups) {
    const aIn = group.some((w) => normA.includes(w));
    const bIn = group.some((w) => normB.includes(w));
    if (aIn && bIn) {
      sameZone = true;
      break;
    }
  }

  return Math.min(
    1,
    Number(Math.max(overlap, sameZone ? 0.62 : overlap).toFixed(4))
  );
}

/**
 * Evaluates timestamp compatibility between a lost report and a found report.
 * An item found within hours/days after being lost scores highest.
 * If found significantly (>24h) before the claimed lost time, score drops sharply.
 */
export function computeTimeCompatibility(
  lostIso: string,
  foundIso: string
): number {
  const lostMs = Date.parse(lostIso);
  const foundMs = Date.parse(foundIso);
  if (Number.isNaN(lostMs) || Number.isNaN(foundMs)) return 0.5;

  const diffHours = (foundMs - lostMs) / (1000 * 60 * 60);

  if (diffHours < -24) {
    // Found more than 24h before it was supposedly lost -> unlikely
    return 0.1;
  }
  if (diffHours < 0) {
    // Small clock/estimation tolerance within 24h
    return 0.72;
  }
  if (diffHours <= 6) return 1.0;
  if (diffHours <= 24) return 0.9;
  if (diffHours <= 72) return 0.75;
  if (diffHours <= 168) return 0.55; // 1 week
  if (diffHours <= 720) return 0.35; // 30 days
  return 0.15;
}

export function generateDeterministicQuestions(
  foundReport: ReportRecord
): VerificationQuestion[] {
  const questions: VerificationQuestion[] = [
    {
      id: "q_distinguishing",
      prompt:
        "Describe any specific stickers, scratches, markings, engravings, or unique internal contents on this item that are not visible publicly.",
      focusArea: "Distinguishing characteristics",
    },
    {
      id: "q_contents_or_detail",
      prompt: `Provide one specific detail about the ${foundReport.itemName}'s accessories, case, strap, or exact compartment contents.`,
      focusArea: "Specific item detail",
    },
    {
      id: "q_context",
      prompt:
        "Where exactly did you last use or place this item before realizing it was missing, and roughly what time?",
      focusArea: "Loss context",
    },
  ];
  return questions;
}

export function evaluateVerificationDeterministically(
  foundReport: ReportRecord,
  lostReport: ReportRecord,
  answers: Array<{ questionId: string; answer: string }>
): VerificationEvaluation {
  const evidenceText = [
    foundReport.privateCharacteristics,
    foundReport.description,
    foundReport.color,
    foundReport.brand,
    foundReport.location,
  ].join(" ");

  const evidenceTokens = new Set(tokenize(evidenceText));
  const privateTokens = tokenize(foundReport.privateCharacteristics);
  const answerText = answers.map((a) => a.answer).join(" ");
  const answerTokens = tokenize(answerText);

  let privateHits = 0;
  for (const tok of privateTokens) {
    if (answerTokens.includes(tok)) privateHits += 1;
  }
  const privateRatio =
    privateTokens.length > 0 ? privateHits / privateTokens.length : 0;

  let generalHits = 0;
  for (const tok of answerTokens) {
    if (evidenceTokens.has(tok)) generalHits += 1;
  }
  const generalRatio =
    answerTokens.length > 0 ? generalHits / Math.min(10, answerTokens.length) : 0;

  // Also check if claimant mentioned location near found location
  const locScore = computeLocationCompatibility(
    answerText + " " + lostReport.location,
    foundReport.location
  );

  const matchRatio = Number(
    Math.min(1, privateRatio * 0.6 + generalRatio * 0.25 + locScore * 0.15).toFixed(
      3
    )
  );

  let recommendation: VerificationEvaluation["recommendation"] = "uncertain";
  let confidenceBand: VerificationEvaluation["confidenceBand"] = "medium";

  if (matchRatio >= 0.45) {
    recommendation = "likely_owner";
    confidenceBand = matchRatio >= 0.68 ? "high" : "medium";
  } else if (matchRatio < 0.2) {
    recommendation = "mismatch";
    confidenceBand = "low";
  }

  return {
    recommendation,
    confidenceBand,
    matchRatio,
    reviewerSummary: `Deterministic evidence evaluation (AI offline/fallback): ${(
      matchRatio * 100
    ).toFixed(
      0
    )}% token alignment with private characteristics. Human finder confirmation required before handover.`,
    evaluatedBy: "deterministic",
    evaluatedAt: new Date().toISOString(),
  };
}
