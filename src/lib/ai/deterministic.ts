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

export function extractIndependentClues(privateText: string): string[] {
  return privateText
    .split(/[.;\n]+|\band\b/i)
    .map((s) => s.trim())
    .filter((s) => tokenize(s).length >= 2);
}

export function generateDeterministicQuestions(
  foundReport: ReportRecord
): VerificationQuestion[] {
  const clues = extractIndependentClues(foundReport.privateCharacteristics);
  const questions: VerificationQuestion[] = [
    {
      id: "q_distinguishing",
      prompt:
        "Describe any unique additions, surface wear, engravings, or distinguishing details on this item and exactly where they appear.",
      focusArea: "Distinguishing physical details",
    },
  ];

  // Ask a second independent question when multiple clues or item-specific details exist
  if (clues.length >= 2 || foundReport.category === "wallets_bags") {
    questions.push({
      id: "q_contents_or_detail",
      prompt: `What specific accessories, case items, or contents belong with this ${foundReport.itemName}?`,
      focusArea: "Accessories or contents",
    });
  }

  if (clues.length >= 3) {
    questions.push({
      id: "q_context",
      prompt:
        "Describe the exact spot and approximate time you last had this item before noticing it was missing.",
      focusArea: "Loss context",
    });
  }

  return questions;
}

const VAGUE_ANSWERS = new Set([
  "yes",
  "no",
  "mine",
  "its mine",
  "it is mine",
  "unknown",
  "not sure",
  "none",
  "nothing",
  "na",
  "n/a",
]);

export function evaluateVerificationDeterministically(
  foundReport: ReportRecord,
  lostReport: ReportRecord,
  answers: Array<{ questionId: string; answer: string }>
): VerificationEvaluation {
  const cleanedAnswers = answers
    .map((a) => a.answer.trim())
    .filter((a) => a.length > 0);
  const joinedAnswers = cleanedAnswers.join(" ");

  const privateTokens = Array.from(
    new Set(tokenize(foundReport.privateCharacteristics))
  );
  // Exclude tokens already disclosed in the public listing so parroting public text does not count
  const publicTokens = new Set(
    tokenize(
      `${foundReport.itemName} ${foundReport.description} ${foundReport.color} ${foundReport.brand}`
    )
  );
  const secretEvidenceTokens = privateTokens.filter((t) => !publicTokens.has(t));
  const evaluationTargets =
    secretEvidenceTokens.length > 0 ? secretEvidenceTokens : privateTokens;

  const insufficientEvidence = evaluationTargets.length < 2;
  const isVagueSubmission =
    cleanedAnswers.length === 0 ||
    cleanedAnswers.every(
      (ans) => VAGUE_ANSWERS.has(ans.toLowerCase()) || tokenize(ans).length < 2
    );

  if (isVagueSubmission) {
    return {
      recommendation: "mismatch",
      confidenceBand: "low",
      matchRatio: 0,
      insufficientEvidence,
      reviewerSummary:
        "Claimant submitted vague or minimal answers without specific identifying details. Human review required.",
      evaluatedBy: "deterministic",
      evaluatedAt: new Date().toISOString(),
    };
  }

  const answerTokens = new Set(tokenize(joinedAnswers));
  let secretHits = 0;
  for (const tok of evaluationTargets) {
    if (answerTokens.has(tok)) secretHits += 1;
  }

  const secretRatio =
    evaluationTargets.length > 0 ? secretHits / evaluationTargets.length : 0;

  const locScore = computeLocationCompatibility(
    joinedAnswers + " " + lostReport.location,
    foundReport.location
  );

  const matchRatio = Number(
    Math.min(1, secretRatio * 0.85 + locScore * 0.15).toFixed(3)
  );

  let recommendation: VerificationEvaluation["recommendation"] = "uncertain";
  let confidenceBand: VerificationEvaluation["confidenceBand"] = "medium";

  if (insufficientEvidence) {
    recommendation = secretRatio >= 0.5 ? "uncertain" : "mismatch";
    confidenceBand = "low";
  } else if (secretRatio >= 0.5 && matchRatio >= 0.52) {
    recommendation = "likely_owner";
    confidenceBand = secretRatio >= 0.75 ? "high" : "medium";
  } else if (secretRatio < 0.2) {
    recommendation = "mismatch";
    confidenceBand = "low";
  }

  return {
    recommendation,
    confidenceBand,
    matchRatio,
    insufficientEvidence,
    reviewerSummary: insufficientEvidence
      ? "Private evidence on the found report is limited; escalated for careful human finder confirmation."
      : `Conservative evidence check: ${(secretRatio * 100).toFixed(
          0
        )}% private-clue alignment (excluding public listing text). Finder approval remains mandatory.`,
    evaluatedBy: "deterministic",
    evaluatedAt: new Date().toISOString(),
  };
}
