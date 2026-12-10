"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Info,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { StatusBadge } from "@/components/StatusBadge";
import type { MatchRecord, SanitizedReport } from "@/lib/types";

interface EnrichedMatch {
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

export default function MatchesPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [items, setItems] = useState<EnrichedMatch[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [claimingMatchId, setClaimingMatchId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    fetch("/api/matches", { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setError(data.error || "Unable to load matches.");
        } else {
          setItems(data.matches ?? []);
        }
      })
      .catch(() => {
        if (active) setError("Network error loading matches.");
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const loading = authLoading || (Boolean(user) && !loaded);

  async function handleStartVerification(matchId: string) {
    setClaimingMatchId(matchId);
    setError(null);
    try {
      const res = await fetch(`/api/matches/${matchId}/claim`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to start ownership verification.");
        return;
      }
      router.push(`/verify/${matchId}`);
    } catch {
      setError("Network error initiating claim.");
    } finally {
      setClaimingMatchId(null);
    }
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-slate-600" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading AI matches...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">AI Matches</h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to review potential matches detected by the Match Detective
          Agent.
        </p>
        <Link
          href="/auth"
          className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[#0f2544] px-5 py-2.5 text-sm font-semibold text-white"
        >
          Go to Sign In
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          AI Matches
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Explainable similarity scores across visual attributes, descriptions,
          locations, and timestamps.
        </p>
      </div>

      <div
        role="note"
        className="flex items-start gap-2.5 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950"
      >
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
        <p>
          <strong>Important:</strong> An AI matching score reflects similarity
          between reports—it never proves ownership or authorizes item
          handover. Every claim requires server-side ownership verification and
          human finder confirmation.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {error}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-base font-semibold text-slate-800">
            No potential matches detected yet for your reports.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            As new lost or found reports are submitted, the Match Detective Agent
            evaluates compatible candidates automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {items.map(({ match, role, lostReport, foundReport, claim }) => {
            const pct = Math.round(match.overallScore * 100);
            const bothHaveImages = Boolean(
              lostReport?.hasImage && foundReport?.hasImage
            );

            let imageValueLabel = "No Photo";
            let imageStatusDetail = "Excluded (missing photo)";
            if (match.factorScores.image !== null) {
              imageValueLabel = `${Math.round(match.factorScores.image * 100)}%`;
              imageStatusDetail = "Visual AI compared";
            } else if (bothHaveImages) {
              if (match.imageComparisonStatus === "ai_unavailable") {
                imageValueLabel = "AI Unavailable";
                imageStatusDetail =
                  "Both photos attached; visual AI unavailable";
              } else if (match.imageComparisonStatus === "skipped_low_text") {
                imageValueLabel = "Skipped";
                imageStatusDetail = "Below text pre-filter threshold";
              } else {
                imageValueLabel = "Not Compared";
                imageStatusDetail =
                  "Both photos attached; retry AI analysis in My Reports";
              }
            }

            const weightedBase =
              match.factorScores.weightedBaseScore ??
              Number(
                (
                  (match.factorScores.image ?? 0) * match.weightsUsed.image +
                  match.factorScores.description *
                    match.weightsUsed.description +
                  match.factorScores.location * match.weightsUsed.location +
                  match.factorScores.time * match.weightsUsed.time
                ).toFixed(4)
              );
            const basePct = Math.round(weightedBase * 100);
            const catPct = Math.round(match.factorScores.categoryBonus * 100);
            const brandColorPct = Math.round(
              match.factorScores.brandColorBonus * 100
            );

            const factors = [
              {
                label: "Image Intelligence",
                valueLabel: imageValueLabel,
                detail: imageStatusDetail,
                weight: match.weightsUsed.image,
              },
              {
                label: "Description Similarity",
                valueLabel: `${Math.round(
                  match.factorScores.description * 100
                )}%`,
                detail: "Text & extracted attributes",
                weight: match.weightsUsed.description,
              },
              {
                label: "Location Compatibility",
                valueLabel: `${Math.round(match.factorScores.location * 100)}%`,
                detail: "Campus zone & proximity",
                weight: match.weightsUsed.location,
              },
              {
                label: "Timestamp Alignment",
                valueLabel: `${Math.round(match.factorScores.time * 100)}%`,
                detail: "Chronological plausibility",
                weight: match.weightsUsed.time,
              },
            ];

            return (
              <article
                key={match.id}
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#0f2544] px-3 py-1 text-xs font-bold text-white">
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        {pct}% Similarity Score
                      </span>
                      <StatusBadge status={match.status} />
                      <span className="text-xs font-medium text-slate-500">
                        Your role:{" "}
                        {role === "owner" ? "Lost Item Owner" : "Finder"}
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
                      disabled={claimingMatchId === match.id}
                      onClick={() => void handleStartVerification(match.id)}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0d9488] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0f766e] disabled:opacity-50"
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      {claimingMatchId === match.id
                        ? "Preparing Questions..."
                        : "Claim & Verify Ownership"}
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

                <p className="mt-3 text-sm text-slate-700">
                  {match.explanation}
                </p>

                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {factors.map((f) => (
                    <div
                      key={f.label}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                        <span>{f.label}</span>
                        <span>Weight {(f.weight * 100).toFixed(0)}%</span>
                      </div>
                      <p className="mt-1 text-base font-bold text-slate-900">
                        {f.valueLabel}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {f.detail}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-700">
                  <span className="font-semibold text-slate-900">
                    Score Breakdown:
                  </span>
                  <span>Weighted Factors: {basePct}%</span>
                  <span aria-hidden="true">+</span>
                  <span>Category Match: +{catPct}%</span>
                  <span aria-hidden="true">+</span>
                  <span>Brand &amp; Color: +{brandColorPct}%</span>
                  <span aria-hidden="true">=</span>
                  <strong className="font-bold text-[#0f2544]">
                    {pct}% Overall Similarity
                  </strong>
                </div>

                <div className="mt-4 grid gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
                  <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                    <p className="font-bold text-slate-900">Lost Report</p>
                    <p className="mt-1">{lostReport?.description}</p>
                    <p className="mt-1 text-slate-500">
                      Location: {lostReport?.location}
                    </p>
                  </div>

                  <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                    <p className="font-bold text-slate-900">Found Report</p>
                    <p className="mt-1">{foundReport?.description}</p>
                    <p className="mt-1 text-slate-500">
                      Location: {foundReport?.location}
                    </p>
                    {foundReport?.imageRestricted && (
                      <p className="mt-2 inline-flex items-center gap-1 font-semibold text-amber-800">
                        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        Sensitive document image protected until claim approval
                      </p>
                    )}
                  </div>
                </div>

                <p className="mt-3 text-xs text-slate-500">{match.disclaimer}</p>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
