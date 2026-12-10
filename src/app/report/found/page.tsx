import { ReportForm } from "@/components/ReportForm";

export default function ReportFoundPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Report a Found Item
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Help return a discovered item safely. Private distinguishing clues are
          never exposed publicly and are used only to verify the rightful owner.
        </p>
      </div>
      <ReportForm mode="found" />
    </div>
  );
}
