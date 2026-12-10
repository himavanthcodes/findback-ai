import {
  CheckCircle2,
  Clock,
  FileText,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { STATUS_LABELS } from "@/lib/config";

export function StatusBadge({ status }: { status: string }) {
  const label = STATUS_LABELS[status] || status;

  switch (status) {
    case "recovered":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-900">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case "approved":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-300 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-900">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case "claim_review":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-900">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case "verification_pending":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case "potential_match":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-300 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-900">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case "rejected":
    case "cancelled":
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-900">
          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-800">
          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
  }
}
