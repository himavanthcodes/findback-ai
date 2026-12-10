"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Loader2,
  PlusCircle,
  RefreshCw,
  SearchCheck,
  Shield,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { StatusBadge } from "@/components/StatusBadge";
import { CATEGORY_LABELS } from "@/lib/config";
import type { SanitizedReport } from "@/lib/types";

export default function MyReportsPage() {
  const { user, loading: authLoading } = useAuth();
  const [reports, setReports] = useState<SanitizedReport[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    if (!user) return;
    setError(null);
    try {
      const res = await fetch("/api/reports?scope=mine", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load reports.");
        return;
      }
      setReports(data.reports ?? []);
    } catch {
      setError("Network error loading reports.");
    } finally {
      setLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    fetch("/api/reports?scope=mine", { cache: "no-store" })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setError(data.error || "Unable to load reports.");
        } else {
          setReports(data.reports ?? []);
        }
      })
      .catch(() => {
        if (active) setError("Network error loading reports.");
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const loading = authLoading || (Boolean(user) && !loaded);

  async function handleRetry(reportId: string) {
    setRetryingId(reportId);
    setError(null);
    try {
      const res = await fetch(`/api/reports/${reportId}/retry`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Retry failed.");
      } else {
        await loadReports();
      }
    } catch {
      setError("Network error during AI retry.");
    } finally {
      setRetryingId(null);
    }
  }

  if (authLoading || loading) {
    return (
      <div className="flex items-center gap-2 py-12 text-slate-600" role="status">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading your reports...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">My Reports</h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to view and manage your lost and found item reports.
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            My Reports
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Track status transitions, extracted AI attributes, and private
            evidence protection for your submitted items.
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/report/lost"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            <SearchCheck className="h-4 w-4 text-[#0d9488]" aria-hidden="true" />
            Report Lost
          </Link>
          <Link
            href="/report/found"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0d9488] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0f766e]"
          >
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            Report Found
          </Link>
        </div>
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

      {reports.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-base font-semibold text-slate-800">
            You have not submitted any reports yet.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Report a lost or found item to activate the FindBack AI multi-agent
            pipeline.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {reports.map((report) => (
            <article
              key={report.id}
              className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span
                      className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold uppercase ${
                        report.type === "lost"
                          ? "bg-navy-900 bg-[#0f2544] text-white"
                          : "bg-teal-700 text-white"
                      }`}
                    >
                      {report.type}
                    </span>
                    <h2 className="mt-1.5 text-lg font-bold text-slate-900">
                      {report.itemName}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {CATEGORY_LABELS[report.category] || report.category} •{" "}
                      {report.color}
                      {report.brand ? ` • ${report.brand}` : ""}
                    </p>
                  </div>
                  <StatusBadge status={report.status} />
                </div>

                {report.imageUrl && (
                  <img
                    src={report.imageUrl}
                    alt={`Uploaded photo of ${report.itemName}`}
                    className="h-40 w-full rounded-xl border border-slate-200 object-cover"
                  />
                )}

                <p className="text-sm text-slate-700">{report.description}</p>

                <dl className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-xs">
                  <div>
                    <dt className="font-semibold text-slate-500">Location</dt>
                    <dd className="text-slate-900">{report.location}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-slate-500">Timestamp</dt>
                    <dd className="text-slate-900">
                      {new Date(report.eventDateTime).toLocaleString()}
                    </dd>
                  </div>
                </dl>

                {report.privateCharacteristics && (
                  <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3 text-xs text-teal-950">
                    <span className="inline-flex items-center gap-1 font-bold">
                      <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                      Private verification clues (only visible to you):
                    </span>{" "}
                    {report.privateCharacteristics}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <span>
                    AI analysis:{" "}
                    <strong className="font-semibold text-slate-900">
                      {report.aiAnalysisStatus}
                    </strong>
                    {report.extractedAttributes?.modelUsed
                      ? ` (${report.extractedAttributes.modelUsed})`
                      : ""}
                  </span>
                  {(report.aiAnalysisStatus === "degraded" ||
                    report.aiAnalysisStatus === "failed") && (
                    <button
                      type="button"
                      disabled={retryingId === report.id}
                      onClick={() => void handleRetry(report.id)}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          retryingId === report.id ? "animate-spin" : ""
                        }`}
                        aria-hidden="true"
                      />
                      Retry AI Analysis
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 flex gap-2 border-t border-slate-100 pt-3">
                <Link
                  href="/matches"
                  className="inline-flex min-h-[40px] items-center rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-200"
                >
                  Check AI Matches
                </Link>
                <Link
                  href="/claims"
                  className="inline-flex min-h-[40px] items-center rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-200"
                >
                  Recovery Status
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
