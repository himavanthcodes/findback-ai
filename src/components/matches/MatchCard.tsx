"use client";

import React from "react";
import Link from "next/link";
import { CameraOff, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import type { MatchRecord, SanitizedReport } from "@/lib/types";

export interface EnrichedMatchItem {
  match: MatchRecord;
  role: "owner" | "finder";
  lostReport: SanitizedReport | null;
  foundReport: SanitizedReport | null;
  claim: {
    id: string;
    status: string;
    attemptCount: number;
    maxAttempts: number;
  } | null;
}

interface FactorBarData {
  label: string;
  valueLabel: string;
  detail: string;
  weight: number;
  progress: number;
}

function resolveImageFactorDisplay(
  match: MatchRecord,
  lostReport: SanitizedReport | null,
  foundReport: SanitizedReport | null
): { label: string; detail: string; progress: number } {
  if (match.factorScores.image !== null) {
    const progress = Math.round(match.factorScores.image * 100);
    return { label: `${progress}%`, detail: "Visual AI compared", progress };
  }
  if (!lostReport?.hasImage || !foundReport?.hasImage) {
    return {
      label: "No Photo",
      detail: "Excluded (missing photo)",
      progress: 0,
    };
  }
  if (match.imageComparisonStatus === "ai_unavailable") {
    return {
      label: "AI Unavailable",
      detail: "Both photos attached; visual AI unavailable",
      progress: 0,
    };
  }
  if (match.imageComparisonStatus === "skipped_low_text") {
    return {
      label: "Skipped",
      detail: "Below pre-filter threshold",
      progress: 0,
    };
  }
  return {
    label: "Not Compared",
    detail: "Both photos attached; recalculate in My Reports",
    progress: 0,
  };
}

function buildFactorBars(
  match: MatchRecord,
  lostReport: SanitizedReport | null,
  foundReport: SanitizedReport | null
): FactorBarData[] {
  const imageDisplay = resolveImageFactorDisplay(match, lostReport, foundReport);
  const hasAttrFactor =
    typeof match.factorScores.attributes === "number" &&
    typeof match.weightsUsed.attributes === "number";

  const bars: FactorBarData[] = [
    {
      label: "Image Intelligence",
      valueLabel: imageDisplay.label,
      detail: imageDisplay.detail,
      weight: match.weightsUsed.image,
      progress: imageDisplay.progress,
    },
    {
      label: "Description",
      valueLabel: `${Math.round(match.factorScores.description * 100)}%`,
      detail: "Semantic text overlap",
      weight: match.weightsUsed.description,
      progress: Math.round(match.factorScores.description * 100),
    },
  ];

  if (hasAttrFactor) {
    const attrPct = Math.round((match.factorScores.attributes ?? 0) * 100);
    bars.push({
      label: "Attributes",
      valueLabel: `${attrPct}%`,
      detail: "Category, brand & color",
      weight: match.weightsUsed.attributes ?? 0,
      progress: attrPct,
    });
  }

  bars.push(
    {
      label: "Location",
      valueLabel: `${Math.round(match.factorScores.location * 100)}%`,
      detail: "Campus proximity",
      weight: match.weightsUsed.location,
      progress: Math.round(match.factorScores.location * 100),
    },
    {
      label: "Timestamp",
      valueLabel: `${Math.round(match.factorScores.time * 100)}%`,
      detail: "Chronological fit",
      weight: match.weightsUsed.time,
      progress: Math.round(match.factorScores.time * 100),
    }
  );

  return bars;
}

interface MatchCardProps {
  item: EnrichedMatchItem;
  claiming: boolean;
  onStartVerification: (matchId: string) => void;
}

/**
 * Renders a side-by-side AI match comparison card with explainable score factors.
 */
export function MatchCard({
  item,
  claiming,
  onStartVerification,
}: MatchCardProps) {
  const { match, role, lostReport, foundReport, claim } = item;
  const pct = Math.round(match.overallScore * 100);
  const factors = buildFactorBars(match, lostReport, foundReport);

  const weightedBase =
    match.factorScores.weightedBaseScore ??
    Number(
      (
        (match.factorScores.image ?? 0) * match.weightsUsed.image +
        match.factorScores.description * match.weightsUsed.description +
        (match.factorScores.attributes ?? 0) *
          (match.weightsUsed.attributes ?? 0) +
        match.factorScores.location * match.weightsUsed.location +
        match.factorScores.time * match.weightsUsed.time
      ).toFixed(4)
    );
  const basePct = Math.round(weightedBase * 100);
  const penaltyPct = Math.round(
    (match.factorScores.contradictionPenalty ?? 0) * 100
  );
  const legacyCatPct = Math.round((match.factorScores.categoryBonus ?? 0) * 100);
  const legacyBrandPct = Math.round(
    (match.factorScores.brandColorBonus ?? 0) * 100
  );

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#0b1d3a] px-3 py-1 text-xs font-bold text-white">
              <Sparkles className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
              {pct}% Similarity Score
            </span>
            <StatusBadge status={match.status} />
            <span className="text-xs font-medium text-slate-500">
              Role: {role === "owner" ? "Lost Item Owner" : "Finder"}
            </span>
          </div>
          <h2 className="mt-2 text-lg font-bold text-slate-900">
            {lostReport?.itemName || "Lost Item"} ↔{" "}
            {foundReport?.itemName || "Found Item"}
          </h2>
        </div>

        {role === "owner" && !claim && (
          <button
            type="button"
            disabled={claiming}
            onClick={() => onStartVerification(match.id)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115e59] disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            {claiming ? "Preparing Questions..." : "Claim & Verify Ownership"}
          </button>
        )}

        {role === "owner" &&
          claim &&
          claim.status === "verification_pending" && (
            <Link
              href={`/verify/${match.id}`}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-400"
            >
              Answer Verification Questions
            </Link>
          )}

        {claim && claim.status !== "verification_pending" && (
          <Link
            href="/claims"
            className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
          >
            Track Claim ({claim.status.replace("_", " ")})
          </Link>
        )}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {[
          { title: "Lost Report", report: lostReport },
          { title: "Found Report", report: foundReport },
        ].map(({ title, report }) => (
          <div
            key={title}
            className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4"
          >
            <div className="flex items-center justify-between text-xs font-bold text-slate-800">
              <span>{title}</span>
              <span className="text-slate-500">
                {report?.location || "Unknown"}
              </span>
            </div>

            {report?.imageUrl ? (
              <img
                src={report.imageUrl}
                alt={`${title}: ${report.itemName}`}
                className="h-40 w-full rounded-lg border border-slate-200 bg-white object-cover"
              />
            ) : report?.imageRestricted ? (
              <div className="flex h-28 flex-col items-center justify-center rounded-lg border border-amber-200 bg-amber-50 px-3 text-center text-xs text-amber-900">
                <Lock className="mb-1 h-5 w-5" aria-hidden="true" />
                Sensitive document image restricted until approval
              </div>
            ) : (
              <div className="flex h-28 flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white px-3 text-center text-xs text-slate-500">
                <CameraOff className="mb-1 h-5 w-5" aria-hidden="true" />
                No photograph attached
              </div>
            )}

            <p className="text-xs text-slate-700">
              {report?.description || "Report unavailable"}
            </p>
          </div>
        ))}
      </div>

      <div
        className={`mt-4 grid gap-3 sm:grid-cols-2 ${
          factors.length >= 5 ? "lg:grid-cols-5" : "lg:grid-cols-4"
        }`}
      >
        {factors.map((f) => (
          <div
            key={f.label}
            className="rounded-xl border border-slate-200 bg-slate-50 p-3"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
              <span>{f.label}</span>
              <span>Wt {(f.weight * 100).toFixed(0)}%</span>
            </div>
            <p className="mt-1 text-base font-bold text-slate-900">
              {f.valueLabel}
            </p>
            <div
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
              aria-hidden="true"
            >
              <div
                className="h-full rounded-full bg-[#0d9488]"
                style={{ width: `${Math.min(100, f.progress)}%` }}
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">{f.detail}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-700">
        <span className="font-semibold text-slate-900">Score Breakdown:</span>
        <span>Weighted Factors: {basePct}%</span>
        {penaltyPct > 0 && (
          <>
            <span aria-hidden="true">−</span>
            <span className="font-medium text-rose-800">
              Contradiction Penalty: {penaltyPct}%
            </span>
          </>
        )}
        {(legacyCatPct > 0 || legacyBrandPct > 0) && (
          <>
            <span aria-hidden="true">+</span>
            <span>Legacy Bonuses: +{legacyCatPct + legacyBrandPct}%</span>
          </>
        )}
        <span aria-hidden="true">=</span>
        <strong className="font-bold text-[#0b1d3a]">
          {pct}% Overall Similarity
        </strong>
      </div>

      <p className="mt-2.5 text-xs text-slate-600">{match.explanation}</p>
      <p className="mt-1 text-[11px] text-slate-500">{match.disclaimer}</p>
    </article>
  );
}
