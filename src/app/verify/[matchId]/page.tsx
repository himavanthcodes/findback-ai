"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2, Shield } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import type { ClaimRecord } from "@/lib/types";

export default function VerifyMatchPage() {
  const params = useParams<{ matchId: string }>();
  const router = useRouter();
  const { user, loading: authLoading, refreshAuth } = useAuth();

  const [claim, setClaim] = useState<ClaimRecord | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    fetch(`/api/matches/${params.matchId}/claim`, {
      method: "POST",
    })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setError(data.error || "Unable to load verification questions.");
        } else {
          setClaim(data.claim);
        }
      })
      .catch(() => {
        if (active) setError("Network error loading verification challenge.");
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [authLoading, params.matchId, user]);

  const loading = authLoading || (Boolean(user) && !loaded);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!claim) return;
    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        answers: claim.questions.map((q) => ({
          questionId: q.id,
          answer: answers[q.id] || "",
        })),
      };
      const res = await fetch(`/api/claims/${claim.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Verification submission failed.");
        return;
      }
      setClaim(data.claim);
      setDone(true);
      await refreshAuth();
    } catch {
      setError("Network error submitting verification answers.");
    } finally {
      setSubmitting(false);
    }
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-slate-600" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Preparing verification questions...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
        <h1 className="text-2xl font-bold text-slate-900">
          Ownership Verification
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in as the lost item owner to answer verification questions.
        </p>
        <Link
          href="/auth"
          className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[#0f2544] px-5 py-2 text-sm font-semibold text-white"
        >
          Sign in
        </Link>
      </div>
    );
  }

  if (done && claim) {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-teal-200 bg-white p-8 shadow-sm">
        <div className="flex items-start gap-3">
          <CheckCircle2
            className="mt-0.5 h-7 w-7 shrink-0 text-teal-600"
            aria-hidden="true"
          />
          <div className="space-y-3">
            <h1 className="text-2xl font-bold text-slate-900">
              Verification Submitted for Finder Review
            </h1>
            <p className="text-sm text-slate-700">
              The Ownership Verification Agent evaluated your responses and
              escalated your claim to the finder for final confirmation. No item
              is handed over automatically by AI alone.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => router.push("/claims")}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-[#0f2544] px-5 py-2.5 text-sm font-semibold text-white"
              >
                Track Claim Status
              </button>
              <Link
                href="/matches"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 px-5 py-2.5 text-sm font-semibold text-slate-800"
              >
                Back to Matches
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Verify Ownership
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Answer these questions generated from private found-item clues. Your
          answers are evaluated securely on the server.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {claim && (
        <form
          onSubmit={handleSubmit}
          className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-700">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Shield className="h-4 w-4 text-[#0d9488]" aria-hidden="true" />
              Never enter passwords, PINs, or full government ID numbers.
            </span>
            <span>
              Attempts: {claim.attemptCount} / {claim.maxAttempts}
            </span>
          </div>

          {claim.questions.map((q, index) => (
            <div key={q.id}>
              <label
                htmlFor={`q_${q.id}`}
                className="block text-sm font-semibold text-slate-900"
              >
                {index + 1}. {q.prompt} <span aria-hidden="true">*</span>
              </label>
              <p className="mt-0.5 text-xs text-slate-500">
                Focus: {q.focusArea}
              </p>
              <textarea
                id={`q_${q.id}`}
                required
                rows={2}
                maxLength={400}
                value={answers[q.id] || ""}
                onChange={(e) =>
                  setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                }
                placeholder="Enter your answer..."
                className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-base"
              />
            </div>
          ))}

          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <Link
              href="/matches"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={submitting || claim.attemptCount >= claim.maxAttempts}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0d9488] px-5 py-2 text-sm font-semibold text-white hover:bg-[#0f766e] disabled:opacity-50"
            >
              {submitting ? "Evaluating..." : "Submit Verification"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
