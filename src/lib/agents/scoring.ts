import { DEFAULT_MATCH_WEIGHTS } from "../config";
import type {
  MatchFactorScores,
  MatchWeights,
  ReportRecord,
} from "../types";
import {
  computeDescriptionSimilarity,
  computeLocationCompatibility,
  computeTimeCompatibility,
} from "../ai/deterministic";

export interface MatchComputationResult {
  overallScore: number;
  factorScores: MatchFactorScores;
  weightsUsed: MatchWeights;
  explanation: string;
  disclaimer: string;
}

export const MATCH_SCORE_DISCLAIMER =
  "Match score reflects multimodal attribute, description, location, and time similarity only. It does not prove or verify ownership.";

export function normalizeWeightsForAvailableFeatures(
  baseWeights: MatchWeights,
  hasImageScore: boolean
): MatchWeights {
  if (hasImageScore) {
    const total =
      baseWeights.image +
      baseWeights.description +
      baseWeights.location +
      baseWeights.time;
    if (total <= 0) return { ...DEFAULT_MATCH_WEIGHTS };
    return {
      image: Number((baseWeights.image / total).toFixed(4)),
      description: Number((baseWeights.description / total).toFixed(4)),
      location: Number((baseWeights.location / total).toFixed(4)),
      time: Number((baseWeights.time / total).toFixed(4)),
    };
  }

  // Re-normalize across description, location, and time when either report has no image
  const nonImageSum =
    baseWeights.description + baseWeights.location + baseWeights.time;
  if (nonImageSum <= 0) {
    return { image: 0, description: 0.5, location: 0.3333, time: 0.1667 };
  }
  return {
    image: 0,
    description: Number((baseWeights.description / nonImageSum).toFixed(4)),
    location: Number((baseWeights.location / nonImageSum).toFixed(4)),
    time: Number((baseWeights.time / nonImageSum).toFixed(4)),
  };
}

export function computeBrandAndColorBonus(
  lost: ReportRecord,
  found: ReportRecord
): number {
  let bonus = 0;

  const lostColors = new Set([
    lost.color.trim().toLowerCase(),
    ...(lost.extractedAttributes?.primaryColors.map((c) => c.toLowerCase()) ||
      []),
  ]);
  const foundColors = new Set([
    found.color.trim().toLowerCase(),
    ...(found.extractedAttributes?.primaryColors.map((c) => c.toLowerCase()) ||
      []),
  ]);

  lostColors.delete("unknown");
  foundColors.delete("unknown");
  lostColors.delete("");
  foundColors.delete("");

  for (const c of lostColors) {
    if (foundColors.has(c)) {
      bonus += 0.08;
      break;
    }
  }

  const lostBrand = (
    lost.brand ||
    lost.extractedAttributes?.brand ||
    ""
  )
    .trim()
    .toLowerCase();
  const foundBrand = (
    found.brand ||
    found.extractedAttributes?.brand ||
    ""
  )
    .trim()
    .toLowerCase();

  if (
    lostBrand &&
    foundBrand &&
    (lostBrand === foundBrand ||
      lostBrand.includes(foundBrand) ||
      foundBrand.includes(lostBrand))
  ) {
    bonus += 0.1;
  }

  return Number(Math.min(0.18, bonus).toFixed(4));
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
  const categoryBonus =
    lostReport.category === foundReport.category ? 0.08 : 0.0;
  const brandColorBonus = computeBrandAndColorBonus(lostReport, foundReport);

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
      locationScore * weightsUsed.location +
      timeScore * weightsUsed.time
    ).toFixed(4)
  );

  const overallScore = Number(
    Math.min(
      1,
      Math.max(0, weightedBaseScore + categoryBonus + brandColorBonus)
    ).toFixed(4)
  );

  const parts: string[] = [];
  if (clampedImage !== null) {
    parts.push(
      `Image similarity ${(clampedImage * 100).toFixed(0)}%${
        imageRationale ? ` (${imageRationale})` : ""
      }`
    );
  } else {
    parts.push(
      "Image comparison excluded from weighted average; weights normalized across description, location, and time"
    );
  }
  parts.push(`Description ${(descriptionScore * 100).toFixed(0)}%`);
  parts.push(`Location ${(locationScore * 100).toFixed(0)}%`);
  parts.push(`Time ${(timeScore * 100).toFixed(0)}%`);
  parts.push(
    `Base weighted score ${(weightedBaseScore * 100).toFixed(0)}% + category (+${(
      categoryBonus * 100
    ).toFixed(0)}%) + brand/color (+${(brandColorBonus * 100).toFixed(
      0
    )}%) = ${(overallScore * 100).toFixed(0)}%`
  );

  return {
    overallScore,
    factorScores: {
      image: clampedImage,
      description: descriptionScore,
      location: locationScore,
      time: timeScore,
      weightedBaseScore,
      categoryBonus,
      brandColorBonus,
    },
    weightsUsed,
    explanation: parts.join(". ") + ".",
    disclaimer: MATCH_SCORE_DISCLAIMER,
  };
}
