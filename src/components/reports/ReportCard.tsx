"use client";

import React from "react";
import Link from "next/link";
import {
  Archive,
  Edit3,
  RefreshCw,
  Shield,
  Trash2,
  Undo2,
} from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { CATEGORY_LABELS } from "@/lib/config";
import type { SanitizedReport } from "@/lib/types";

interface ReportCardProps {
  report: SanitizedReport;
  busy: boolean;
  retrying: boolean;
  onRetry: (reportId: string) => void;
  onEdit: (report: SanitizedReport) => void;
  onWithdraw: (report: SanitizedReport) => void;
  onArchive: (report: SanitizedReport) => void;
  onDelete: (report: SanitizedReport) => void;
}

/**
 * Displays an owner's lost/found report card with status metadata and permitted actions.
 */
export function ReportCard({
  report,
  busy,
  retrying,
  onRetry,
  onEdit,
  onWithdraw,
  onArchive,
  onDelete,
}: ReportCardProps) {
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
    <article className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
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
            disabled={retrying || report.isArchived}
            onClick={() => onRetry(report.id)}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`}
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
            onClick={() => onEdit(report)}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </button>
        )}

        {canWithdraw && hasActiveClaim && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onWithdraw(report)}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            Withdraw
          </button>
        )}

        {canArchive && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onArchive(report)}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            Archive
          </button>
        )}

        {canDelete && (
          <button
            type="button"
            onClick={() => onDelete(report)}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Delete
          </button>
        )}
      </div>
    </article>
  );
}
