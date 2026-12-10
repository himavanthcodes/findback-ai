import { DEFAULT_MATCH_WEIGHTS } from "../config";
import type {
  MatchFactorScores,
  MatchWeights,
  ReportRecord,
} from "../types";
import {
  areCategoriesCompatible,
  computeDescriptionSimilarity,
  computeLocationCompatibility,
  computeTimeCompatibility,
  tokenize,
} from "../ai/deterministic";

export interface MatchComputationResult {
  overallScore: number;
  factorScores: MatchFactorScores;
  weightsUsed: MatchWeights;
  explanation: string;
  disclaimer: string;
}

export const MATCH_SCORE_DISCLAIMER =
  "Match score reflects multimodal attribute, description, location, and time similarity only. Identical images or high scores never verify physical item identity or ownership.";

const COLOR_SYNONYMS: Record<string, string> = {
  grey: "gray",
  navy: "blue",
  crimson: "red",
  maroon: "red",
  charcoal: "black",
  obsidian: "black",
  cream: "beige",
  tan: "brown",
};

function normalizeColors(report: ReportRecord): Set<string> {
  const raw = [
    report.color,
    ...(report.extractedAttributes?.primaryColors || []),
  ].join(" ");
  const result = new Set<string>();
  for (const tok of tokenize(raw)) {
    if (tok === "unknown" || tok === "matte" || tok === "dark" || tok === "light") {
      continue;
    }
    result.add(COLOR_SYNONYMS[tok] || tok);
  }
  return result;
}

function normalizeBrand(report: ReportRecord): string {
  const raw = (report.brand || report.extractedAttributes?.brand || "")
    .trim()
    .toLowerCase();
  if (!raw || raw === "unknown" || raw === "none" || raw === "unbranded") {
    return "";
  }
  return raw;
}

export function normalizeWeightsForAvailableFeatures(
  baseWeights: MatchWeights,
  hasImageScore: boolean
): MatchWeights {
  const attrWeight = baseWeights.attributes ?? 0.15;
  if (hasImageScore) {
    const total =
      baseWeights.image +
      baseWeights.description +
      attrWeight +
      baseWeights.location +
      baseWeights.time;
    if (total <= 0) return { ...DEFAULT_MATCH_WEIGHTS };
    return {
      image: Number((baseWeights.image / total).toFixed(4)),
      description: Number((baseWeights.description / total).toFixed(4)),
      attributes: Number((attrWeight / total).toFixed(4)),
      location: Number((baseWeights.location / total).toFixed(4)),
      time: Number((baseWeights.time / total).toFixed(4)),
    };
  }

  const nonImageSum =
    baseWeights.description +
    attrWeight +
    baseWeights.location +
    baseWeights.time;
  if (nonImageSum <= 0) {
    return {
      image: 0,
      description: 0.4,
      attributes: 0.2,
      location: 0.25,
      time: 0.15,
    };
  }
  return {
    image: 0,
    description: Number((baseWeights.description / nonImageSum).toFixed(4)),
    attributes: Number((attrWeight / nonImageSum).toFixed(4)),
    location: Number((baseWeights.location / nonImageSum).toFixed(4)),
    time: Number((baseWeights.time / nonImageSum).toFixed(4)),
  };
}

/**
 * Evaluates category, brand, and color compatibility on a strict [0, 1] scale
 * with explicit contradiction detection (no additive inflation).
 */
export function evaluateAttributeCompatibility(
  lost: ReportRecord,
  found: ReportRecord
): {
  attributeScore: number;
  contradictionPenalty: number;
  notes: string[];
} {
  let score = 0;
  let penalty = 0;
  const notes: string[] = [];

  // Category (up to 0.40)
  if (lost.category === found.category) {
    score += 0.4;
  } else if (areCategoriesCompatible(lost.category, found.category)) {
    score += 0.2;
  } else {
    penalty += 0.15;
    notes.push("Categories conflict");
  }

  // Brand (up to 0.30)
  const lostBrand = normalizeBrand(lost);
  const foundBrand = normalizeBrand(found);
  if (lostBrand && foundBrand) {
    if (
      lostBrand === foundBrand ||
      lostBrand.includes(foundBrand) ||
      foundBrand.includes(lostBrand)
    ) {
      score += 0.3;
      notes.push("Brand matches");
    } else {
      penalty += 0.18;
      notes.push(`Brand mismatch (${lostBrand} vs ${foundBrand})`);
    }
  } else {
    score += 0.12; // neutral when brand unknown
  }

  // Color (up to 0.30)
  const lostColors = normalizeColors(lost);
  const foundColors = normalizeColors(found);
  if (lostColors.size > 0 && foundColors.size > 0) {
    let colorOverlap = false;
    for (const c of lostColors) {
      if (foundColors.has(c)) {
        colorOverlap = true;
        break;
      }
    }
    if (colorOverlap) {
      score += 0.3;
      notes.push("Color aligns");
    } else {
      penalty += 0.12;
      notes.push("Colors differ");
    }
  } else {
    score += 0.12;
  }

  return {
    attributeScore: Number(Math.min(1, Math.max(0, score)).toFixed(4)),
    contradictionPenalty: Number(Math.min(0.45, penalty).toFixed(4)),
    notes,
  };
}

export function computeMatchScore(params: {
  lostReport: ReportRecord;
  foundReport: ReportRecord;
  imageSimilarity: number | null;
  imageRationale?: string;
  baseWeights?: MatchWeights;
}): MatchComputationResult {
  const { lostReport, foundReport, imageSimilarity, imageRationale } = params;
  const baseWeights = params.baseWeights ?? DEFAULT_MATCH_WEIGHTS;

  const descriptionScore = computeDescriptionSimilarity(lostReport, foundReport);
  const locationScore = computeLocationCompatibility(
    lostReport.location,
    foundReport.location
  );
  const timeScore = computeTimeCompatibility(
    lostReport.eventDateTime,
    foundReport.eventDateTime
  );
  const { attributeScore, contradictionPenalty: attrPenalty, notes } =
    evaluateAttributeCompatibility(lostReport, foundReport);

  // Additional penalty when found timestamp is implausibly before lost timestamp
  let totalPenalty = attrPenalty;
  if (timeScore <= 0.15) {
    totalPenalty += 0.12;
    notes.push("Timeline implausible (found well before reported loss)");
  }
  totalPenalty = Number(Math.min(0.5, totalPenalty).toFixed(4));

  const hasImageScore =
    typeof imageSimilarity === "number" && Number.isFinite(imageSimilarity);
  const clampedImage = hasImageScore
    ? Math.max(0, Math.min(1, Number(imageSimilarity!.toFixed(4))))
    : null;

  const weightsUsed = normalizeWeightsForAvailableFeatures(
    baseWeights,
    hasImageScore
  );

  const weightedBaseScore = Number(
    (
      (clampedImage ?? 0) * weightsUsed.image +
      descriptionScore * weightsUsed.description +
      attributeScore * (weightsUsed.attributes ?? 0) +
      locationScore * weightsUsed.location +
      timeScore * weightsUsed.time
    ).toFixed(4)
  );

  const overallScore = Number(
    Math.min(1, Math.max(0, weightedBaseScore - totalPenalty)).toFixed(4)
  );

  const parts: string[] = [];
  if (clampedImage !== null) {
    parts.push(
      `Visual similarity ${(clampedImage * 100).toFixed(0)}%${
        imageRationale ? ` (${imageRationale})` : " (visual comparison recorded)"
      }`
    );
  } else {
    parts.push(
      "Visual comparison excluded; weights normalized across description, attributes, location, and time"
    );
  }
  parts.push(`Description ${(descriptionScore * 100).toFixed(0)}%`);
  parts.push(`Attributes ${(attributeScore * 100).toFixed(0)}%`);
  parts.push(`Location ${(locationScore * 100).toFixed(0)}%`);
  parts.push(`Time ${(timeScore * 100).toFixed(0)}%`);
  if (totalPenalty > 0) {
    parts.push(
      `Contradiction adjustment -${(totalPenalty * 100).toFixed(0)}% (${notes.join(
        ", "
      )})`
    );
  }
  parts.push(
    `Weighted score ${(weightedBaseScore * 100).toFixed(0)}%${
      totalPenalty > 0 ? ` - ${(totalPenalty * 100).toFixed(0)}%` : ""
    } = ${(overallScore * 100).toFixed(0)}%`
  );

  return {
    overallScore,
    factorScores: {
      image: clampedImage,
      description: descriptionScore,
      attributes: attributeScore,
      location: locationScore,
      time: timeScore,
      weightedBaseScore,
      contradictionPenalty: totalPenalty,
      categoryBonus: 0,
      brandColorBonus: 0,
    },
    weightsUsed,
    explanation: parts.join(". ") + ".",
    disclaimer: MATCH_SCORE_DISCLAIMER,
  };
}
