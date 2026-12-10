"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, Loader2, PackageCheck } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import {
  ClaimCard,
  type EnrichedClaimItem,
} from "@/components/claims/ClaimCard";

export default function ClaimsPage() {
  const { user, loading: authLoading, refreshAuth } = useAuth();
  const [claims, setClaims] = useState<EnrichedClaimItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadClaims = useCallback(async () => {
    if (!user) return;
    setError(null);
    try {
      const res = await fetch("/api/claims", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load claims.");
        return;
      }
      setClaims(data.claims ?? []);
    } catch {
      setError("Network error loading claims.");
    } finally {
      setLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    fetch("/api/claims", { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setError(data.error || "Unable to load claims.");
        } else {
          setClaims(data.claims ?? []);
        }
      })
      .catch(() => {
        if (active) setError("Network error loading claims.");
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const loading = authLoading || (Boolean(user) && !loaded);

  async function handleDecision(
    claimId: string,
    action: "approve" | "reject" | "recover" | "cancel"
  ) {
    setActingId(claimId);
    setError(null);
    try {
      const res = await fetch(`/api/claims/${claimId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Action failed.");
        return;
      }
      await loadClaims();
      await refreshAuth();
    } catch {
      setError("Network error updating claim status.");
    } finally {
      setActingId(null);
    }
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-slate-600" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading recovery workflow...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
        <h1 className="text-2xl font-bold text-slate-900">
          Recovery &amp; Claim Tracking
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to review verification claims, approve handovers, or confirm
          item recovery.
        </p>
        <Link
          href="/auth"
          className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[#0b1d3a] px-5 py-2 text-sm font-semibold text-white"
        >
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Recovery &amp; Claim Tracking
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Track each recovery stage, review claimant answers, authorize safe
          handovers, and confirm item return.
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

      {claims.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <PackageCheck
            className="mx-auto h-10 w-10 text-slate-400"
            aria-hidden="true"
          />
          <p className="mt-2 text-base font-semibold text-slate-800">
            No active claims or recoveries yet.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Once a match moves into ownership verification, its full recovery
            timeline appears here.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {claims.map((item) => (
            <ClaimCard
              key={item.claim.id}
              item={item}
              acting={actingId === item.claim.id}
              onDecision={(id, act) => void handleDecision(id, act)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
