"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Edit3,
  Loader2,
  PlusCircle,
  RefreshCw,
  Search,
  SearchCheck,
  Shield,
  Trash2,
  Undo2,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { StatusBadge } from "@/components/StatusBadge";
import { CATEGORY_LABELS, STATUS_LABELS } from "@/lib/config";
import type { ItemCategory, SanitizedReport } from "@/lib/types";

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

  // Edit dialog state
  const editDialogRef = useRef<HTMLDialogElement>(null);
  const [editingReport, setEditingReport] = useState<SanitizedReport | null>(null);
  const [editItemName, setEditItemName] = useState("");
  const [editCategory, setEditCategory] = useState<ItemCategory>("electronics");
  const [editColor, setEditColor] = useState("");
  const [editBrand, setEditBrand] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [editDateTime, setEditDateTime] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editAdditionalInfo, setEditAdditionalInfo] = useState("");
  const [editPrivateClues, setEditPrivateClues] = useState("");
  const [editHandover, setEditHandover] = useState("");
  const [editSensitive, setEditSensitive] = useState(false);
  const [editImageAction, setEditImageAction] = useState<
    "keep" | "remove" | "replace"
  >("keep");
  const [editReplacementImg, setEditReplacementImg] = useState<{
    mimeType: "image/jpeg" | "image/png" | "image/webp";
    dataBase64: string;
    fileName: string;
  } | null>(null);

  // Delete confirmation dialog state
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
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

  function openEditModal(report: SanitizedReport) {
    setEditingReport(report);
    setEditItemName(report.itemName);
    setEditCategory(report.category);
    setEditColor(report.color);
    setEditBrand(report.brand);
    setEditLocation(report.location);
    const dt = new Date(report.eventDateTime);
    dt.setMinutes(dt.getMinutes() - dt.getTimezoneOffset());
    setEditDateTime(dt.toISOString().slice(0, 16));
    setEditDescription(report.description);
    setEditAdditionalInfo(report.additionalInfo || "");
    setEditPrivateClues(report.privateCharacteristics || "");
    setEditHandover(report.handoverInstructions || "");
    setEditSensitive(report.isSensitiveDocument);
    setEditImageAction("keep");
    setEditReplacementImg(null);
    editDialogRef.current?.showModal();
  }

  function handleReplacementPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("Please choose a JPEG, PNG, or WebP image.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const idx = dataUrl.indexOf(",");
      if (idx === -1) return;
      setEditReplacementImg({
        mimeType: file.type as "image/jpeg" | "image/png" | "image/webp",
        dataBase64: dataUrl.slice(idx + 1),
        fileName: file.name,
      });
      setEditImageAction("replace");
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingReport) return;
    setBusyId(editingReport.id);
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        action: "edit",
        itemName: editItemName,
        category: editCategory,
        color: editColor,
        brand: editBrand,
        location: editLocation,
        eventDateTime: new Date(editDateTime).toISOString(),
        description: editDescription,
        imageAction: editImageAction,
        ...(editImageAction === "replace" && editReplacementImg
          ? {
              image: {
                mimeType: editReplacementImg.mimeType,
                dataBase64: editReplacementImg.dataBase64,
              },
            }
          : {}),
      };

      if (editingReport.type === "lost") {
        payload.additionalInfo = editAdditionalInfo;
      } else {
        payload.privateCharacteristics = editPrivateClues;
        payload.handoverInstructions = editHandover;
        payload.isSensitiveDocument = editSensitive;
      }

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
      editDialogRef.current?.close();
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
        deleteDialogRef.current?.close();
        return;
      }
      deleteDialogRef.current?.close();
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
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0d9488] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0f766e]"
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
          {filteredReports.map((report) => {
            const isRecoveredOrApproved =
              report.status === "recovered" || report.status === "approved";
            const hasActiveClaim =
              report.status === "verification_pending" ||
              report.status === "claim_review";
            const canEdit = report.status !== "recovered" && !report.isArchived;
            const canWithdraw =
              !report.isArchived &&
              report.status !== "recovered" &&
              report.status !== "cancelled";
            const canArchive =
              !report.isArchived &&
              (isRecoveredOrApproved ||
                report.status === "cancelled" ||
                report.status === "rejected");
            const canDelete = !isRecoveredOrApproved && !hasActiveClaim;

            return (
              <article
                key={report.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold uppercase ${
                            report.type === "lost"
                              ? "bg-[#0b1d3a] text-white"
                              : "bg-[#0f766e] text-white"
                          }`}
                        >
                          {report.type}
                        </span>
                        {report.isArchived && (
                          <span className="rounded-md bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700">
                            Archived
                          </span>
                        )}
                      </div>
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
                      className="h-44 w-full rounded-xl border border-slate-200 bg-slate-50 object-cover"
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
                        Private verification clues (owner-only):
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
                    <button
                      type="button"
                      disabled={retryingId === report.id || report.isArchived}
                      onClick={() => void handleRetry(report.id)}
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          retryingId === report.id ? "animate-spin" : ""
                        }`}
                        aria-hidden="true"
                      />
                      {report.aiAnalysisStatus === "completed"
                        ? "Re-analyze & Recalculate"
                        : "Retry AI Analysis"}
                    </button>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <Link
                    href="/matches"
                    className="inline-flex min-h-[38px] items-center rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-200"
                  >
                    Matches
                  </Link>
                  <Link
                    href="/claims"
                    className="inline-flex min-h-[38px] items-center rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-200"
                  >
                    Recovery
                  </Link>

                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => openEditModal(report)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit
                    </button>
                  )}

                  {canWithdraw && hasActiveClaim && (
                    <button
                      type="button"
                      disabled={busyId === report.id}
                      onClick={() => void handleReportAction(report, "withdraw")}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                    >
                      <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Withdraw
                    </button>
                  )}

                  {canArchive && (
                    <button
                      type="button"
                      disabled={busyId === report.id}
                      onClick={() => void handleReportAction(report, "archive")}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                      Archive
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeletingReport(report);
                        deleteDialogRef.current?.showModal();
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Delete
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Accessible Native Edit Dialog */}
      <dialog
        ref={editDialogRef}
        aria-labelledby="edit-dialog-title"
        className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <h1 id="edit-dialog-title" className="text-xl font-bold text-slate-900">
          Edit Report: {editingReport?.itemName}
        </h1>
        <form onSubmit={handleSaveEdit} className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="edit-item-name"
                className="block text-xs font-semibold text-slate-800"
              >
                Item name
              </label>
              <input
                id="edit-item-name"
                required
                minLength={2}
                value={editItemName}
                onChange={(e) => setEditItemName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="edit-category"
                className="block text-xs font-semibold text-slate-800"
              >
                Category
              </label>
              <select
                id="edit-category"
                value={editCategory}
                onChange={(e) => setEditCategory(e.target.value as ItemCategory)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="edit-color"
                className="block text-xs font-semibold text-slate-800"
              >
                Color
              </label>
              <input
                id="edit-color"
                required
                minLength={2}
                value={editColor}
                onChange={(e) => setEditColor(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="edit-brand"
                className="block text-xs font-semibold text-slate-800"
              >
                Brand
              </label>
              <input
                id="edit-brand"
                value={editBrand}
                onChange={(e) => setEditBrand(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="edit-location"
                className="block text-xs font-semibold text-slate-800"
              >
                Location
              </label>
              <input
                id="edit-location"
                required
                minLength={3}
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="edit-datetime"
                className="block text-xs font-semibold text-slate-800"
              >
                Date and time
              </label>
              <input
                id="edit-datetime"
                type="datetime-local"
                required
                value={editDateTime}
                onChange={(e) => setEditDateTime(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="edit-description"
              className="block text-xs font-semibold text-slate-800"
            >
              Description
            </label>
            <textarea
              id="edit-description"
              required
              minLength={10}
              rows={3}
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          {editingReport?.type === "lost" ? (
            <div>
              <label
                htmlFor="edit-additional"
                className="block text-xs font-semibold text-slate-800"
              >
                Additional identifying info
              </label>
              <textarea
                id="edit-additional"
                rows={2}
                value={editAdditionalInfo}
                onChange={(e) => setEditAdditionalInfo(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-teal-200 bg-teal-50/40 p-3">
              <div>
                <label
                  htmlFor="edit-private"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Private distinguishing characteristics
                </label>
                <input
                  id="edit-private"
                  required
                  minLength={5}
                  disabled={
                    editingReport?.status === "verification_pending" ||
                    editingReport?.status === "claim_review"
                  }
                  value={editPrivateClues}
                  onChange={(e) => setEditPrivateClues(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label
                  htmlFor="edit-handover"
                  className="block text-xs font-semibold text-slate-800"
                >
                  Safe handover instructions
                </label>
                <input
                  id="edit-handover"
                  required
                  minLength={5}
                  value={editHandover}
                  onChange={(e) => setEditHandover(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-800">
                <input
                  type="checkbox"
                  checked={editSensitive}
                  onChange={(e) => setEditSensitive(e.target.checked)}
                  className="h-4 w-4 accent-[#0d9488]"
                />
                Restrict sensitive document photo access
              </label>
            </div>
          )}

          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
            <p className="font-semibold text-slate-800">Photograph options</p>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  name="imgAction"
                  checked={editImageAction === "keep"}
                  onChange={() => setEditImageAction("keep")}
                />
                Keep current ({editingReport?.hasImage ? "attached" : "none"})
              </label>
              {editingReport?.hasImage && (
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="imgAction"
                    checked={editImageAction === "remove"}
                    onChange={() => setEditImageAction("remove")}
                  />
                  Remove photo
                </label>
              )}
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800">
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleReplacementPhoto}
                  className="visually-hidden"
                />
                Replace / Upload photo
              </label>
              {editReplacementImg && (
                <span className="text-teal-700">
                  Selected: {editReplacementImg.fileName}
                </span>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
            <button
              type="button"
              onClick={() => editDialogRef.current?.close()}
              className="min-h-[42px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyId === editingReport?.id}
              className="min-h-[42px] rounded-xl bg-[#0b1d3a] px-5 py-2 text-sm font-semibold text-white hover:bg-[#15315b] disabled:opacity-50"
            >
              {busyId === editingReport?.id ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </dialog>

      {/* Accessible Native Delete Confirmation Dialog */}
      <dialog
        ref={deleteDialogRef}
        aria-labelledby="delete-dialog-title"
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
      >
        <h1 id="delete-dialog-title" className="text-lg font-bold text-slate-900">
          Delete report?
        </h1>
        <p className="mt-2 text-sm text-slate-700">
          Are you sure you want to permanently delete{" "}
          <strong className="font-semibold text-slate-900">
            {deletingReport?.itemName}
          </strong>
          ? Any associated photo and unapproved match records will be cleaned up.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => {
              deleteDialogRef.current?.close();
              setDeletingReport(null);
            }}
            className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busyId === deletingReport?.id}
            onClick={() => void handleConfirmDelete()}
            className="min-h-[42px] rounded-xl bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
          >
            {busyId === deletingReport?.id ? "Deleting..." : "Delete Report"}
          </button>
        </div>
      </dialog>
    </div>
  );
}
