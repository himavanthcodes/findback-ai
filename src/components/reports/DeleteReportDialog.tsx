"use client";

import React, { useEffect, useRef } from "react";
import type { SanitizedReport } from "@/lib/types";

interface DeleteReportDialogProps {
  report: SanitizedReport;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

/**
 * Accessible native confirmation dialog for deleting an eligible report.
 */
export function DeleteReportDialog({
  report,
  busy,
  onClose,
  onConfirm,
}: DeleteReportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="delete-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
    >
      <h1 id="delete-dialog-title" className="text-lg font-bold text-slate-900">
        Delete report?
      </h1>
      <p className="mt-2 text-sm text-slate-700">
        Are you sure you want to permanently delete{" "}
        <strong className="font-semibold text-slate-900">
          {report.itemName}
        </strong>
        ? Any associated photo and unapproved match records will be cleaned up.
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          autoFocus
          onClick={onClose}
          className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onConfirm()}
          className="min-h-[42px] rounded-xl bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
        >
          {busy ? "Deleting..." : "Delete Report"}
        </button>
      </div>
    </dialog>
  );
}
