import { ReportForm } from "@/components/ReportForm";

export default function ReportLostPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 sm:text-3xl">
          Report a Lost Item
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Submit details of your missing belonging. Photographs are optional—AI
          automatically compares your report against found submissions.
        </p>
      </div>
      <ReportForm mode="lost" />
    </div>
  );
}
