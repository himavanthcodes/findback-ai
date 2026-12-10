"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  PlusCircle,
  Search,
  SearchCheck,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { DeleteReportDialog } from "@/components/reports/DeleteReportDialog";
import { EditReportDialog } from "@/components/reports/EditReportDialog";
import { ReportCard } from "@/components/reports/ReportCard";
import { CATEGORY_LABELS, STATUS_LABELS } from "@/lib/config";
import type { SanitizedReport } from "@/lib/types";

export default function MyReportsPage() {
  const { user, loading: authLoading, refreshAuth } = useAuth();
  const [reports, setReports] = useState<SanitizedReport[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Search, filter, and sort state
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "lost" | "found">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"newest" | "oldest" | "status">("newest");
  const [showArchived, setShowArchived] = useState(false);

  // Active dialog targets
  const [editingReport, setEditingReport] = useState<SanitizedReport | null>(
    null
  );
  const [deletingReport, setDeletingReport] = useState<SanitizedReport | null>(
    null
  );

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

  const filteredReports = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = reports.filter((r) => {
      if (!showArchived && r.isArchived) return false;
      if (typeFilter !== "all" && r.type !== typeFilter) return false;
      if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (q) {
        const hay = `${r.itemName} ${r.description} ${r.location} ${r.color} ${r.brand}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "oldest") return a.createdAt.localeCompare(b.createdAt);
      if (sortBy === "status") return a.status.localeCompare(b.status);
      return b.createdAt.localeCompare(a.createdAt);
    });
    return list;
  }, [
    reports,
    showArchived,
    typeFilter,
    categoryFilter,
    statusFilter,
    query,
    sortBy,
  ]);

  async function handleRetry(reportId: string) {
    setRetryingId(reportId);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/reports/${reportId}/retry`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Retry failed.");
      } else {
        setFeedback(
          `Re-analyzed "${data.report?.itemName}". ${
            data.updatedMatches || 0
          } existing match(es) recalculated, ${
            data.matchesFound || 0
          } new match(es) created.`
        );
        await loadReports();
      }
    } catch {
      setError("Network error during AI retry.");
    } finally {
      setRetryingId(null);
    }
  }

  async function handleSaveEdit(payload: Record<string, unknown>) {
    if (!editingReport) return;
    setBusyId(editingReport.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/reports/${editingReport.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to save report edits.");
        return;
      }
      setEditingReport(null);
      setFeedback(
        `Updated "${data.report.itemName}". ${
          data.reanalyzed
            ? `Re-analyzed and recalculated ${data.updatedMatches} match(es).`
            : "No AI re-analysis required."
        }`
      );
      await loadReports();
    } catch {
      setError("Network error while saving report changes.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleReportAction(
    report: SanitizedReport,
    action: "withdraw" | "archive"
  ) {
    setBusyId(report.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/reports/${report.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `Unable to ${action} report.`);
        return;
      }
      setFeedback(
        action === "withdraw"
          ? `Safely withdrew "${report.itemName}" and cancelled any open claims.`
          : `Archived "${report.itemName}" while preserving recovery history.`
      );
      await loadReports();
      await refreshAuth();
    } catch {
      setError(`Network error while performing ${action}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingReport) return;
    setBusyId(deletingReport.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/reports/${deletingReport.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to delete report.");
        setDeletingReport(null);
        return;
      }
      setFeedback(
        `Deleted "${deletingReport.itemName}" and cleaned up ${
          data.deletedMatches || 0
        } linked match(es).`
      );
      setDeletingReport(null);
      await loadReports();
      await refreshAuth();
    } catch {
      setError("Network error deleting report.");
    } finally {
      setBusyId(null);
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
          Sign in to view, edit, filter, withdraw, or delete your lost and found
          item reports.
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
            My Reports
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Search, filter, edit, or safely withdraw and delete your submitted
            items.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/report/lost"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            <SearchCheck className="h-4 w-4 text-[#0d9488]" aria-hidden="true" />
            Report Lost
          </Link>
          <Link
            href="/report/found"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115e59]"
          >
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            Report Found
          </Link>
        </div>
      </div>

      {/* Search, Filter & Sort Controls */}
      <search className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <label
              htmlFor="reports-search"
              className="block text-xs font-semibold text-slate-700"
            >
              Search reports
            </label>
            <div className="relative mt-1">
              <Search
                className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="reports-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search item, location, color, brand..."
                className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="filter-type"
              className="block text-xs font-semibold text-slate-700"
            >
              Report type
            </label>
            <select
              id="filter-type"
              value={typeFilter}
              onChange={(e) =>
                setTypeFilter(e.target.value as "all" | "lost" | "found")
              }
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="all">All types</option>
              <option value="lost">Lost</option>
              <option value="found">Found</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-category"
              className="block text-xs font-semibold text-slate-700"
            >
              Category
            </label>
            <select
              id="filter-category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="all">All categories</option>
              {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-status"
              className="block text-xs font-semibold text-slate-700"
            >
              Status
            </label>
            <select
              id="filter-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
            >
              <option value="all">All statuses</option>
              {Object.entries(STATUS_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs">
          <div className="flex items-center gap-3">
            <label htmlFor="sort-reports" className="font-semibold text-slate-700">
              Sort by:
            </label>
            <select
              id="sort-reports"
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as "newest" | "oldest" | "status")
              }
              className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="status">Status</option>
            </select>

            <label className="inline-flex items-center gap-1.5 text-slate-700">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="h-4 w-4 accent-[#0d9488]"
              />
              Show archived
            </label>
          </div>

          <span className="text-slate-500">
            Showing {filteredReports.length} of {reports.length} report(s)
          </span>
        </div>
      </search>

      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 rounded-xl border border-teal-300 bg-teal-50 p-4 text-sm text-teal-950"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-teal-700" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {filteredReports.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-base font-semibold text-slate-800">
            No reports match your current view.
          </p>
          <p className="mt-1 text-sm text-slate-600">
            Submit a new lost or found report, or adjust your search and filter
            criteria.
          </p>
        </div>
      ) : (
        <div className="grid gap-5 md:grid-cols-2">
          {filteredReports.map((report) => (
            <ReportCard
              key={report.id}
              report={report}
              busy={busyId === report.id}
              retrying={retryingId === report.id}
              onRetry={(id) => void handleRetry(id)}
              onEdit={(r) => setEditingReport(r)}
              onWithdraw={(r) => void handleReportAction(r, "withdraw")}
              onArchive={(r) => void handleReportAction(r, "archive")}
              onDelete={(r) => setDeletingReport(r)}
            />
          ))}
        </div>
      )}

      {editingReport && (
        <EditReportDialog
          key={editingReport.id}
          report={editingReport}
          busy={busyId === editingReport.id}
          onClose={() => setEditingReport(null)}
          onError={(msg) => setError(msg)}
          onSubmit={handleSaveEdit}
        />
      )}

      {deletingReport && (
        <DeleteReportDialog
          key={deletingReport.id}
          report={deletingReport}
          busy={busyId === deletingReport.id}
          onClose={() => setDeletingReport(null)}
          onConfirm={handleConfirmDelete}
        />
      )}
    </div>
  );
}
