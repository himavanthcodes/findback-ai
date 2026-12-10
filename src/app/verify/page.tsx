"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, ShieldCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { StatusBadge } from "@/components/StatusBadge";

interface ClaimEntry {
  claim: {
    id: string;
    matchId: string;
    status: string;
    attemptCount: number;
    maxAttempts: number;
  };
  role: "finder" | "claimant";
  foundReport: { itemName: string } | null;
}

export default function VerifyIndexPage() {
  const { user, loading: authLoading } = useAuth();
  const [claims, setClaims] = useState<ClaimEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    fetch("/api/claims", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { claims: [] }))
      .then((data) => {
        if (active) setClaims(data.claims ?? []);
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const loading = authLoading || (Boolean(user) && !loaded);

  if (authLoading || loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-slate-600" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading verification tasks...
      </div>
    );
  }

  const pendingForOwner = claims.filter(
    (c) => c.role === "claimant" && c.claim.status === "verification_pending"
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Ownership Verification
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Answer targeted verification questions generated from hidden item
          evidence without revealing expected answers.
        </p>
      </div>

      {!user ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm text-slate-700">
            Sign in to view your pending ownership verifications.
          </p>
          <Link
            href="/auth"
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[#0f2544] px-5 py-2 text-sm font-semibold text-white"
          >
            Sign in
          </Link>
        </div>
      ) : pendingForOwner.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
          <ShieldCheck
            className="mx-auto h-10 w-10 text-[#0d9488]"
            aria-hidden="true"
          />
          <p className="mt-2 text-base font-semibold text-slate-900">
            No pending ownership verification questions.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Visit AI Matches to start a claim on a matched item, or check
            Recovery Tracking for active claims.
          </p>
          <div className="mt-4 flex justify-center gap-3">
            <Link
              href="/matches"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115e59]"
            >
              Go to AI Matches
            </Link>
            <Link
              href="/claims"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800"
            >
              Recovery Tracking
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {pendingForOwner.map((entry) => (
            <div
              key={entry.claim.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div>
                <StatusBadge status={entry.claim.status} />
                <h2 className="mt-2 text-lg font-bold text-slate-900">
                  {entry.foundReport?.itemName || "Matched Item"}
                </h2>
                <p className="text-xs text-slate-600">
                  Attempts used: {entry.claim.attemptCount} /{" "}
                  {entry.claim.maxAttempts}
                </p>
              </div>
              <Link
                href={`/verify/${entry.claim.matchId}`}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-[#0f2544] px-4 py-2 text-sm font-semibold text-white"
              >
                Complete Verification
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
