"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  Lock,
  Sparkles,
  Trash2,
} from "lucide-react";
import { CATEGORY_LABELS } from "@/lib/config";
import type { ItemCategory, ReportType, SanitizedReport } from "@/lib/types";
import { useAuth } from "./AuthProvider";

interface ReportFormProps {
  mode: ReportType;
}

function getDefaultLocalDateTime(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export function ReportForm({ mode }: ReportFormProps) {
  const { user, demoAccounts, loginDemo, refreshAuth } = useAuth();
  const isFound = mode === "found";

  const [itemName, setItemName] = useState("");
  const [category, setCategory] = useState<ItemCategory>("electronics");
  const [color, setColor] = useState("");
  const [brand, setBrand] = useState("");
  const [location, setLocation] = useState("");
  const [eventDateTime, setEventDateTime] = useState(() =>
    getDefaultLocalDateTime()
  );
  const [description, setDescription] = useState("");
  const [additionalInfo, setAdditionalInfo] = useState("");
  const [privateCharacteristics, setPrivateCharacteristics] = useState("");
  const [handoverInstructions, setHandoverInstructions] = useState("");
  const [isSensitiveDocument, setIsSensitiveDocument] = useState(false);
  const [sensitivityTouched, setSensitivityTouched] = useState(false);

  const [imageData, setImageData] = useState<{
    mimeType: "image/jpeg" | "image/png" | "image/webp";
    dataBase64: string;
    previewUrl: string;
    fileName: string;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    report: SanitizedReport;
    matchesFound: number;
  } | null>(null);

  // Default sensitive toggle handled directly in category onChange handler

  function handleImageSelect(e: React.ChangeEvent<HTMLInputElement>) {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) {
      setError("Please upload a JPEG, PNG, or WebP photograph.");
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setError("Photograph must be 4 MB or smaller.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const img = new Image();
      img.onload = () => {
        const maxDim = 1024;
        let width = img.naturalWidth || maxDim;
        let height = img.naturalHeight || maxDim;
        if (width > maxDim || height > maxDim) {
          const scale = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx && (file.size > 200 * 1024 || width !== img.naturalWidth)) {
          ctx.drawImage(img, 0, 0, width, height);
          const compressedUrl = canvas.toDataURL("image/jpeg", 0.84);
          const commaIdx = compressedUrl.indexOf(",");
          if (commaIdx !== -1) {
            setImageData({
              mimeType: "image/jpeg",
              dataBase64: compressedUrl.slice(commaIdx + 1),
              previewUrl: compressedUrl,
              fileName: file.name,
            });
            return;
          }
        }

        const commaIdx = dataUrl.indexOf(",");
        if (commaIdx === -1) {
          setError("Unable to read image file.");
          return;
        }
        setImageData({
          mimeType: file.type as "image/jpeg" | "image/png" | "image/webp",
          dataBase64: dataUrl.slice(commaIdx + 1),
          previewUrl: dataUrl,
          fileName: file.name,
        });
      };
      img.onerror = () => {
        setError("Unable to decode selected image.");
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!user) {
      setError("Please sign in before submitting a report.");
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        type: mode,
        itemName,
        category,
        description,
        color,
        brand,
        location,
        eventDateTime: new Date(eventDateTime).toISOString(),
        additionalInfo,
        image: imageData
          ? {
              mimeType: imageData.mimeType,
              dataBase64: imageData.dataBase64,
            }
          : null,
        ...(isFound
          ? {
              privateCharacteristics,
              handoverInstructions,
              isSensitiveDocument,
            }
          : {}),
      };

      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Unable to submit report.");
        return;
      }

      setResult({
        report: json.report,
        matchesFound: json.matchesFound ?? 0,
      });
      await refreshAuth();
    } catch {
      setError("Network error while submitting report. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (result) {
    const aiDegraded = result.report.aiAnalysisStatus === "degraded";
    return (
      <section
        aria-live="polite"
        className="rounded-2xl border border-teal-200 bg-white p-6 shadow-sm sm:p-8"
      >
        <div className="flex items-start gap-3">
          <CheckCircle2
            className="mt-0.5 h-7 w-7 shrink-0 text-teal-600"
            aria-hidden="true"
          />
          <div className="space-y-3">
            <h2 className="text-xl font-bold text-slate-900">
              {isFound ? "Found Item Reported" : "Lost Item Reported"}
            </h2>
            <p className="text-sm text-slate-700">
              Your report for{" "}
              <strong className="font-semibold text-slate-900">
                {result.report.itemName}
              </strong>{" "}
              has been saved and processed by the FindBack AI multi-agent
              pipeline.
            </p>

            {aiDegraded && (
              <div
                role="status"
                className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
              >
                <strong>Deterministic AI fallback active:</strong>{" "}
                {result.report.aiErrorMessage ||
                  "Gemini multimodal analysis was unavailable; deterministic attribute, description, location, and time matching ran cleanly. You can retry AI analysis from My Reports."}
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
              <p className="font-semibold text-slate-900">
                Automatic Match Detective Result:{" "}
                <span className="text-teal-700">
                  {result.matchesFound} potential match
                  {result.matchesFound === 1 ? "" : "es"} found
                </span>
              </p>
              {result.report.extractedAttributes && (
                <p className="mt-1 text-slate-600">
                  Extracted summary:{" "}
                  {result.report.extractedAttributes.summary}
                </p>
              )}
            </div>

            <div className="flex flex-wrap gap-3 pt-2">
              {result.matchesFound > 0 && (
                <Link
                  href="/matches"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0d9488] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0f766e]"
                >
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  Inspect AI Matches
                </Link>
              )}
              <Link
                href="/reports"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                View My Reports
              </Link>
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setItemName("");
                  setDescription("");
                  setPrivateCharacteristics("");
                  setImageData(null);
                }}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Submit Another Report
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {!user && (
        <div
          role="region"
          aria-label="Sign in prompt"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-5"
        >
          <p className="text-sm font-semibold text-amber-950">
            Sign in required to submit and track your report
          </p>
          <p className="mt-1 text-sm text-amber-900">
            Your session keeps your private verification details and matches
            protected. Sign in or pick a demo campus account:
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {demoAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => void loginDemo(acc.email)}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-[#0f2544] px-4 py-2 text-xs font-semibold text-white hover:bg-[#173660]"
              >
                Use Demo: {acc.name}
              </button>
            ))}
            <Link
              href="/auth"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-amber-700 bg-white px-4 py-2 text-xs font-semibold text-amber-950 hover:bg-amber-100"
            >
              Sign in / Register
            </Link>
          </div>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
        noValidate={false}
      >
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
          >
            <AlertCircle
              className="mt-0.5 h-5 w-5 shrink-0 text-rose-700"
              aria-hidden="true"
            />
            <span>{error}</span>
          </div>
        )}

        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="itemName"
              className="block text-sm font-semibold text-slate-900"
            >
              Item name <span aria-hidden="true">*</span>
            </label>
            <input
              id="itemName"
              name="itemName"
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
              placeholder={
                isFound
                  ? "e.g., Navy Sony Wireless Headphones"
                  : "e.g., Sony WH-1000XM5 Headphones"
              }
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="category"
              className="block text-sm font-semibold text-slate-900"
            >
              Category <span aria-hidden="true">*</span>
            </label>
            <select
              id="category"
              name="category"
              required
              value={category}
              onChange={(e) => {
                const next = e.target.value as ItemCategory;
                setCategory(next);
                if (next === "id_cards_documents") {
                  setIsSensitiveDocument(true);
                } else if (!sensitivityTouched) {
                  setIsSensitiveDocument(false);
                }
              }}
              className="mt-1.5 min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            >
              {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="color"
              className="block text-sm font-semibold text-slate-900"
            >
              Primary color <span aria-hidden="true">*</span>
            </label>
            <input
              id="color"
              name="color"
              type="text"
              required
              minLength={2}
              maxLength={50}
              value={color}
              onChange={(e) => setColor(e.target.value)}
              placeholder="e.g., Midnight Blue, Matte Black"
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="brand"
              className="block text-sm font-semibold text-slate-900"
            >
              Brand (if known)
            </label>
            <input
              id="brand"
              name="brand"
              type="text"
              maxLength={60}
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              placeholder="e.g., Apple, Sony, Herschel"
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="location"
              className="block text-sm font-semibold text-slate-900"
            >
              {isFound ? "Location found" : "Last known location"}{" "}
              <span aria-hidden="true">*</span>
            </label>
            <input
              id="location"
              name="location"
              type="text"
              required
              minLength={3}
              maxLength={160}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="e.g., Main Library 2nd Floor Study Commons"
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="eventDateTime"
              className="block text-sm font-semibold text-slate-900"
            >
              {isFound ? "Date and time found" : "Date and time of loss"}{" "}
              <span aria-hidden="true">*</span>
            </label>
            <input
              id="eventDateTime"
              name="eventDateTime"
              type="datetime-local"
              required
              value={eventDateTime}
              onChange={(e) => setEventDateTime(e.target.value)}
              className="mt-1.5 min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="description"
            className="block text-sm font-semibold text-slate-900"
          >
            Public description <span aria-hidden="true">*</span>
          </label>
          <p id="description-hint" className="mt-0.5 text-xs text-slate-600">
            {isFound
              ? "Describe general appearance only. Keep secret/unique details in the Private Characteristics box below."
              : "Describe size, case, visible features, and context so AI can match accurately."}
          </p>
          <textarea
            id="description"
            name="description"
            required
            minLength={10}
            maxLength={1500}
            rows={3}
            aria-describedby="description-hint"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe the item clearly..."
            className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
          />
        </div>

        {!isFound && (
          <div>
            <label
              htmlFor="additionalInfo"
              className="block text-sm font-semibold text-slate-900"
            >
              Additional identifying information
            </label>
            <textarea
              id="additionalInfo"
              name="additionalInfo"
              maxLength={600}
              rows={2}
              value={additionalInfo}
              onChange={(e) => setAdditionalInfo(e.target.value)}
              placeholder="Optional stickers, engraving, case contents, or distinctive wear..."
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
            />
          </div>
        )}

        {isFound && (
          <fieldset className="space-y-4 rounded-xl border border-teal-200 bg-teal-50/50 p-4">
            <legend className="flex items-center gap-1.5 px-2 text-sm font-bold text-navy-900 text-slate-900">
              <Lock className="h-4 w-4 text-teal-700" aria-hidden="true" />
              Protected Verification &amp; Handover Information
            </legend>

            <div>
              <label
                htmlFor="privateCharacteristics"
                className="block text-sm font-semibold text-slate-900"
              >
                Private distinguishing characteristics{" "}
                <span aria-hidden="true">*</span>
              </label>
              <p
                id="private-hint"
                className="mt-0.5 text-xs text-slate-700"
              >
                Stored securely on the server. Never displayed publicly or in
                match explanations—used only by the Ownership Verification Agent
                to test claimants.
              </p>
              <textarea
                id="privateCharacteristics"
                name="privateCharacteristics"
                required
                minLength={5}
                maxLength={1000}
                rows={2}
                aria-describedby="private-hint"
                value={privateCharacteristics}
                onChange={(e) => setPrivateCharacteristics(e.target.value)}
                placeholder="e.g., Has a green robot sticker inside the lid and initials 'S.C.' on the strap"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
              />
            </div>

            <div>
              <label
                htmlFor="handoverInstructions"
                className="block text-sm font-semibold text-slate-900"
              >
                Safe collection or handover instructions{" "}
                <span aria-hidden="true">*</span>
              </label>
              <p
                id="handover-hint"
                className="mt-0.5 text-xs text-slate-700"
              >
                Shared with the claimant only after you approve their ownership
                claim.
              </p>
              <input
                id="handoverInstructions"
                name="handoverInstructions"
                type="text"
                required
                minLength={5}
                maxLength={500}
                aria-describedby="handover-hint"
                value={handoverInstructions}
                onChange={(e) => setHandoverInstructions(e.target.value)}
                placeholder="e.g., Pick up at Student Union Lost & Found Desk (Room 104, Mon-Fri 9am-5pm)"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900"
              />
            </div>

            <div className="flex items-start gap-2.5">
              <input
                id="isSensitiveDocument"
                name="isSensitiveDocument"
                type="checkbox"
                checked={isSensitiveDocument}
                onChange={(e) => {
                  setSensitivityTouched(true);
                  setIsSensitiveDocument(e.target.checked);
                }}
                className="mt-1 h-4 w-4 accent-[#0d9488]"
              />
              <label
                htmlFor="isSensitiveDocument"
                className="text-sm text-slate-800"
              >
                Restrict photo access (recommended for ID cards, passports,
                student badges, or financial cards)
              </label>
            </div>
          </fieldset>
        )}

        <div>
          <label
            htmlFor="itemPhoto"
            className="block text-sm font-semibold text-slate-900"
          >
            Item photograph {isFound ? "(recommended)" : "(optional)"}
          </label>
          <p id="photo-hint" className="mt-0.5 text-xs text-slate-600">
            JPEG, PNG, or WebP up to 4 MB.{" "}
            {isFound
              ? "AI extracts visual attributes once and protects sensitive document images."
              : "If you do not have a photo, AI automatically adjusts matching weights across description, location, and time."}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-3">
            <label
              htmlFor="itemPhoto"
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
            >
              <Camera className="h-4 w-4 text-teal-700" aria-hidden="true" />
              {imageData ? "Change photograph" : "Upload photograph"}
            </label>
            <input
              id="itemPhoto"
              name="itemPhoto"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              aria-describedby="photo-hint"
              onChange={handleImageSelect}
              className="visually-hidden"
            />
            {imageData && (
              <button
                type="button"
                onClick={() => setImageData(null)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-100"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Remove photo ({imageData.fileName})
              </button>
            )}
          </div>

          {imageData && (
            <div className="mt-3">
              <img
                src={imageData.previewUrl}
                alt={`Preview of ${itemName || "uploaded item"}`}
                className="h-40 w-40 rounded-xl border border-slate-200 object-cover"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-5">
          <Link
            href="/"
            className="inline-flex min-h-[46px] items-center rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting || !user}
            className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#0f2544] px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#173660] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2
                  className="h-4 w-4 animate-spin"
                  aria-hidden="true"
                />
                Running AI Detective Pipeline...
              </>
            ) : isFound ? (
              "Submit Found Report"
            ) : (
              "Submit Lost Report"
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
