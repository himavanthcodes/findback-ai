"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, Info, Loader2 } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import {
  MatchCard,
  type EnrichedMatchItem,
} from "@/components/matches/MatchCard";

export default function MatchesPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [items, setItems] = useState<EnrichedMatchItem[]>([]);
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
          {items.map((item) => (
            <MatchCard
              key={item.match.id}
              item={item}
              claiming={claimingMatchId === item.match.id}
              onStartVerification={(id) => void handleStartVerification(id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
