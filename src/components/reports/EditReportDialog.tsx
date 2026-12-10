"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  readAndCompressImageFile,
  type ClientPreparedImage,
} from "@/lib/client-image";
import { CATEGORY_LABELS } from "@/lib/config";
import type { ItemCategory, SanitizedReport } from "@/lib/types";

interface EditReportDialogProps {
  report: SanitizedReport;
  busy: boolean;
  onClose: () => void;
  onError: (message: string) => void;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}

function toLocalDateTimeValue(isoString: string): string {
  const dt = new Date(isoString);
  dt.setMinutes(dt.getMinutes() - dt.getTimezoneOffset());
  return dt.toISOString().slice(0, 16);
}

/**
 * Accessible native modal dialog for editing an owner's active lost or found report.
 */
export function EditReportDialog({
  report,
  busy,
  onClose,
  onError,
  onSubmit,
}: EditReportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [itemName, setItemName] = useState(report.itemName);
  const [category, setCategory] = useState<ItemCategory>(report.category);
  const [color, setColor] = useState(report.color);
  const [brand, setBrand] = useState(report.brand);
  const [location, setLocation] = useState(report.location);
  const [eventDateTime, setEventDateTime] = useState(() =>
    toLocalDateTimeValue(report.eventDateTime)
  );
  const [description, setDescription] = useState(report.description);
  const [additionalInfo, setAdditionalInfo] = useState(
    report.additionalInfo || ""
  );
  const [privateClues, setPrivateClues] = useState(
    report.privateCharacteristics || ""
  );
  const [handover, setHandover] = useState(report.handoverInstructions || "");
  const [sensitive, setSensitive] = useState(report.isSensitiveDocument);
  const [imageAction, setImageAction] = useState<"keep" | "remove" | "replace">(
    "keep"
  );
  const [replacementImg, setReplacementImg] =
    useState<ClientPreparedImage | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }, []);

  async function handleReplacementPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const prepared = await readAndCompressImageFile(file);
      setReplacementImg(prepared);
      setImageAction("replace");
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : "Please choose a valid JPEG, PNG, or WebP image."
      );
    }
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      action: "edit",
      itemName,
      category,
      color,
      brand,
      location,
      eventDateTime: new Date(eventDateTime).toISOString(),
      description,
      imageAction,
      ...(imageAction === "replace" && replacementImg
        ? {
            image: {
              mimeType: replacementImg.mimeType,
              dataBase64: replacementImg.dataBase64,
            },
          }
        : {}),
    };

    if (report.type === "lost") {
      payload.additionalInfo = additionalInfo;
    } else {
      payload.privateCharacteristics = privateClues;
      payload.handoverInstructions = handover;
      payload.isSensitiveDocument = sensitive;
    }

    await onSubmit(payload);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="edit-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
    >
      <h1 id="edit-dialog-title" className="text-xl font-bold text-slate-900">
        Edit Report: {report.itemName}
      </h1>
      <form onSubmit={handleFormSubmit} className="mt-4 space-y-4">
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
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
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
              value={category}
              onChange={(e) => setCategory(e.target.value as ItemCategory)}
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
              value={color}
              onChange={(e) => setColor(e.target.value)}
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
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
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
              value={location}
              onChange={(e) => setLocation(e.target.value)}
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
              value={eventDateTime}
              onChange={(e) => setEventDateTime(e.target.value)}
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
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        {report.type === "lost" ? (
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
              value={additionalInfo}
              onChange={(e) => setAdditionalInfo(e.target.value)}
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
                  report.status === "verification_pending" ||
                  report.status === "claim_review"
                }
                value={privateClues}
                onChange={(e) => setPrivateClues(e.target.value)}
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
                value={handover}
                onChange={(e) => setHandover(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-800">
              <input
                type="checkbox"
                checked={sensitive}
                onChange={(e) => setSensitive(e.target.checked)}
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
                checked={imageAction === "keep"}
                onChange={() => setImageAction("keep")}
              />
              Keep current ({report.hasImage ? "attached" : "none"})
            </label>
            {report.hasImage && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="radio"
                  name="imgAction"
                  checked={imageAction === "remove"}
                  onChange={() => setImageAction("remove")}
                />
                Remove photo
              </label>
            )}
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleReplacementPhoto(e)}
                className="visually-hidden"
              />
              Replace / Upload photo
            </label>
            {replacementImg && (
              <span className="text-teal-700">
                Selected: {replacementImg.fileName}
              </span>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="min-h-[42px] rounded-xl bg-[#0b1d3a] px-5 py-2 text-sm font-semibold text-white hover:bg-[#15315b] disabled:opacity-50"
          >
            {busy ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
