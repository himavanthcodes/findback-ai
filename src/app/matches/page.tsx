"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CameraOff,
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
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
        <h1 className="text-2xl font-bold text-slate-900">AI Matches</h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to review potential matches detected by the Match Detective
          Agent.
        </p>
        <Link
          href="/auth"
          className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[#0b1d3a] px-5 py-2.5 text-sm font-semibold text-white"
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
          Side-by-side comparison with normalized multimodal similarity weights
          and transparent score math.
        </p>
      </div>

      <div
        role="note"
        className="flex items-start gap-2.5 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950"
      >
        <Info className="mt-0.5 h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
        <p>
          <strong>Important:</strong> An AI similarity score—even with identical
          or near-identical photos—never proves ownership or authorizes item
          handover. Ownership verification and human finder confirmation remain
          mandatory.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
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
        <div className="space-y-6">
          {items.map(({ match, role, lostReport, foundReport, claim }) => {
            const pct = Math.round(match.overallScore * 100);
            const bothHaveImages = Boolean(
              lostReport?.hasImage && foundReport?.hasImage
            );

            let imageValueLabel = "No Photo";
            let imageStatusDetail = "Excluded (missing photo)";
            let imageProgressPct = 0;
            if (match.factorScores.image !== null) {
              imageProgressPct = Math.round(match.factorScores.image * 100);
              imageValueLabel = `${imageProgressPct}%`;
              imageStatusDetail = "Visual AI compared";
            } else if (bothHaveImages) {
              if (match.imageComparisonStatus === "ai_unavailable") {
                imageValueLabel = "AI Unavailable";
                imageStatusDetail =
                  "Both photos attached; visual AI unavailable";
              } else if (match.imageComparisonStatus === "skipped_low_text") {
                imageValueLabel = "Skipped";
                imageStatusDetail = "Below pre-filter threshold";
              } else {
                imageValueLabel = "Not Compared";
                imageStatusDetail =
                  "Both photos attached; recalculate in My Reports";
              }
            }

            const hasAttrFactor =
              typeof match.factorScores.attributes === "number" &&
              typeof match.weightsUsed.attributes === "number";

            const weightedBase =
              match.factorScores.weightedBaseScore ??
              Number(
                (
                  (match.factorScores.image ?? 0) * match.weightsUsed.image +
                  match.factorScores.description *
                    match.weightsUsed.description +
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
            const legacyCatPct = Math.round(
              (match.factorScores.categoryBonus ?? 0) * 100
            );
            const legacyBrandPct = Math.round(
              (match.factorScores.brandColorBonus ?? 0) * 100
            );

            const factors = [
              {
                label: "Image Intelligence",
                valueLabel: imageValueLabel,
                detail: imageStatusDetail,
                weight: match.weightsUsed.image,
                progress: imageProgressPct,
              },
              {
                label: "Description",
                valueLabel: `${Math.round(
                  match.factorScores.description * 100
                )}%`,
                detail: "Semantic text overlap",
                weight: match.weightsUsed.description,
                progress: Math.round(match.factorScores.description * 100),
              },
              ...(hasAttrFactor
                ? [
                    {
                      label: "Attributes",
                      valueLabel: `${Math.round(
                        (match.factorScores.attributes ?? 0) * 100
                      )}%`,
                      detail: "Category, brand & color",
                      weight: match.weightsUsed.attributes ?? 0,
                      progress: Math.round(
                        (match.factorScores.attributes ?? 0) * 100
                      ),
                    },
                  ]
                : []),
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
              },
            ];

            return (
              <article
                key={match.id}
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
              >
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

                {/* Side-by-side comparison */}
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

                {/* Factor bars */}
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
                      <p className="mt-1 text-[11px] text-slate-500">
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
                      <span>
                        Legacy Bonuses: +{legacyCatPct + legacyBrandPct}%
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">=</span>
                  <strong className="font-bold text-[#0b1d3a]">
                    {pct}% Overall Similarity
                  </strong>
                </div>

                <p className="mt-2.5 text-xs text-slate-600">
                  {match.explanation}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  {match.disclaimer}
                </p>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
