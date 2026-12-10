"use client";

import React from "react";
import Link from "next/link";
import { CheckCircle2, MapPin, ShieldCheck, XCircle } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import type { ClaimRecord, MatchRecord, SanitizedReport } from "@/lib/types";

export interface EnrichedClaimItem {
  claim: ClaimRecord;
  role: "finder" | "claimant";
  match: MatchRecord | null;
  lostReport: SanitizedReport | null;
  foundReport: SanitizedReport | null;
}

const CLAIM_STAGES = [
  { key: "verification_pending", label: "Verify" },
  { key: "claim_review", label: "Review" },
  { key: "approved", label: "Approved" },
  { key: "recovered", label: "Recovered" },
];

interface ClaimCardProps {
  item: EnrichedClaimItem;
  acting: boolean;
  onDecision: (
    claimId: string,
    action: "approve" | "reject" | "recover" | "cancel"
  ) => void;
}

/**
 * Displays a recovery claim card with role-appropriate review actions and timeline progress.
 */
export function ClaimCard({ item, acting, onDecision }: ClaimCardProps) {
  const { claim, role, foundReport, lostReport } = item;
  const stageIdx = CLAIM_STAGES.findIndex((s) => s.key === claim.status);

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={claim.status} />
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
              {role === "finder"
                ? "Your Action: Finder / Custodian"
                : "Your Action: Claimant"}
            </span>
          </div>
          <h2 className="mt-2 text-lg font-bold text-slate-900">
            {foundReport?.itemName || lostReport?.itemName || "Item Claim"}
          </h2>
          <p className="text-xs text-slate-500">
            Claim ID: {claim.id} • Attempts: {claim.attemptCount} /{" "}
            {claim.maxAttempts}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {role === "claimant" && claim.status === "verification_pending" && (
            <Link
              href={`/verify/${claim.matchId}`}
              className="inline-flex min-h-[42px] items-center rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950"
            >
              Answer Verification
            </Link>
          )}

          {role === "finder" && claim.status === "claim_review" && (
            <>
              <button
                type="button"
                disabled={acting}
                onClick={() => onDecision(claim.id, "approve")}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#0f766e] px-4 py-2 text-sm font-semibold text-white hover:bg-[#115e59] disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Approve Claim
              </button>
              <button
                type="button"
                disabled={acting}
                onClick={() => onDecision(claim.id, "reject")}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-900 hover:bg-rose-100 disabled:opacity-50"
              >
                <XCircle className="h-4 w-4" aria-hidden="true" />
                Reject Claim
              </button>
            </>
          )}

          {role === "finder" && claim.status === "approved" && (
            <button
              type="button"
              disabled={acting}
              onClick={() => onDecision(claim.id, "recover")}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Mark Item Recovered
            </button>
          )}
        </div>
      </div>

      {stageIdx !== -1 && (
        <ol aria-label="Claim progress" className="mt-4 grid grid-cols-4 gap-2">
          {CLAIM_STAGES.map((stage, i) => {
            const reached = i <= stageIdx;
            return (
              <li
                key={stage.key}
                className={`rounded-lg border px-2.5 py-1.5 text-center text-xs font-semibold ${
                  reached
                    ? "border-teal-300 bg-teal-50 text-teal-900"
                    : "border-slate-200 bg-slate-50 text-slate-400"
                }`}
              >
                {i + 1}. {stage.label}
              </li>
            );
          })}
        </ol>
      )}

      {claim.evaluation && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
          <p className="font-bold text-slate-900">
            Ownership Verification Assessment:{" "}
            <span className="uppercase text-[#0f766e]">
              {claim.evaluation.recommendation.replace("_", " ")}
            </span>{" "}
            ({claim.evaluation.confidenceBand} confidence)
          </p>
          {role === "finder" && claim.evaluation.reviewerSummary && (
            <p className="mt-1 text-slate-700">
              {claim.evaluation.reviewerSummary}
            </p>
          )}
        </div>
      )}

      {claim.answers.length > 0 && (
        <div className="mt-4 space-y-2 rounded-xl border border-slate-200 p-4">
          <h3 className="text-xs font-bold tracking-wider text-slate-600 uppercase">
            Submitted Verification Responses
          </h3>
          {claim.questions.map((q) => {
            const ans = claim.answers.find((a) => a.questionId === q.id);
            return (
              <div key={q.id} className="text-sm">
                <p className="font-semibold text-slate-800">{q.prompt}</p>
                <p className="text-slate-600">Answer: {ans?.answer || "—"}</p>
              </div>
            );
          })}
        </div>
      )}

      {claim.handoverInstructions && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-950">
          <MapPin
            className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700"
            aria-hidden="true"
          />
          <div>
            <p className="font-bold">Safe Handover Instructions</p>
            <p className="mt-0.5">{claim.handoverInstructions}</p>
          </div>
        </div>
      )}
    </article>
  );
}
