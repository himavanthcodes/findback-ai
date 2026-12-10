import { NextResponse } from "next/server";
import { orchestrateNewReport } from "@/lib/agents/coordinator";
import {
  handleApiError,
  prepareValidatedUploadedImage,
  requireMutatingAuth,
} from "@/lib/api-helpers";
import { getAuthenticatedUser } from "@/lib/auth/session";
import {
  sameDemoCohort,
  sanitizeMatchForViewer,
  sanitizeReportForViewer,
} from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";
import type { ImageRecord, ReportRecord } from "@/lib/types";
import { createFoundReportSchema, createLostReportSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(req: Request) {
  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope") || "mine";
  const typeParam = url.searchParams.get("type");
  const limitParam = Number.parseInt(url.searchParams.get("limit") || "50", 10);
  const limit = Number.isFinite(limitParam)
    ? Math.min(100, Math.max(1, limitParam))
    : 50;

  if (scope === "mine") {
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required to view your reports." },
        { status: 401 }
      );
    }
    const allReports = await storage.listReports({
      userId: user.id,
      type: typeParam === "lost" || typeParam === "found" ? typeParam : undefined,
      limit,
    });
    const reports = allReports.filter((r) =>
      sameDemoCohort(
        { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
        { isDemo: r.isDemo, demoWorkspaceId: r.demoWorkspaceId }
      )
    );
    return NextResponse.json({
      reports: reports.map((r) =>
        sanitizeReportForViewer(r, { viewerId: user.id })
      ),
    });
  }

  // Public sanitized feed strictly isolates demo vs real records & demo workspaces
  const reports = await storage.listReports({
    type: typeParam === "lost" || typeParam === "found" ? typeParam : undefined,
    limit,
  });
  const filtered = reports.filter(
    (r) =>
      !r.isArchived &&
      sameDemoCohort(
        { isDemo: user?.isDemo ?? false, demoWorkspaceId: user?.demoWorkspaceId },
        { isDemo: r.isDemo, demoWorkspaceId: r.demoWorkspaceId }
      )
  );

  return NextResponse.json({
    reports: filtered.map((r) =>
      sanitizeReportForViewer(r, { viewerId: user?.id ?? null })
    ),
  });
}

export async function POST(req: Request) {
  const auth = await requireMutatingAuth(req, {
    authMessage: "Please sign in before submitting a report.",
    rateLimitKeyPrefix: "reports:create",
    maxRequests: 15,
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const rawType = (body as { type?: unknown })?.type;
  const parsed =
    rawType === "found"
      ? createFoundReportSchema.safeParse(body)
      : rawType === "lost"
        ? createLostReportSchema.safeParse(body)
        : null;

  if (!parsed) {
    return NextResponse.json(
      { error: "Report type must be 'lost' or 'found'." },
      { status: 400 }
    );
  }
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message || "Validation failed.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const { user, storage } = auth;
  const data = parsed.data;
  const reportId = `rep_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  const userMarkedSensitive =
    data.type === "found" ? Boolean(data.isSensitiveDocument) : false;
  const isSensitiveDocument =
    userMarkedSensitive || data.category === "id_cards_documents";

  let imageId: string | null = null;
  let imageMimeType: string | null = null;

  if (data.image) {
    const prepared = await prepareValidatedUploadedImage(data.image);
    if (!prepared.ok) return prepared.response;

    imageId = `img_${crypto.randomUUID()}`;
    imageMimeType = prepared.image.mimeType;

    const imageRecord: ImageRecord = {
      id: imageId,
      ownerId: user.id,
      reportId,
      isDemo: Boolean(user.isDemo),
      ...(user.demoWorkspaceId ? { demoWorkspaceId: user.demoWorkspaceId } : {}),
      mimeType: prepared.image.mimeType,
      sizeBytes: prepared.image.sizeBytes,
      dataBase64: prepared.image.dataBase64,
      isSensitive: isSensitiveDocument,
      createdAt: now,
    };
    await storage.saveImage(imageRecord);
  }

  const report: ReportRecord = {
    id: reportId,
    userId: user.id,
    isDemo: Boolean(user.isDemo),
    ...(user.demoWorkspaceId ? { demoWorkspaceId: user.demoWorkspaceId } : {}),
    isArchived: false,
    type: data.type,
    itemName: data.itemName,
    category: data.category,
    description: data.description,
    color: data.color,
    brand: data.brand,
    location: data.location,
    eventDateTime: new Date(data.eventDateTime).toISOString(),
    additionalInfo: data.additionalInfo,
    privateCharacteristics:
      data.type === "found" ? data.privateCharacteristics : "",
    handoverInstructions: data.type === "found" ? data.handoverInstructions : "",
    isSensitiveDocument,
    userMarkedSensitive,
    imageId,
    imageMimeType,
    extractedAttributes: null,
    aiAnalysisStatus: "pending",
    aiErrorMessage: null,
    status: "reported",
    createdAt: now,
    updatedAt: now,
  };

  try {
    await storage.createReport(report);
    const workflowResult = await orchestrateNewReport({ report, storage });

    const sanitizedMatches = await Promise.all(
      workflowResult.matches.map(async (m) => {
        const [lostRep, foundRep] = await Promise.all([
          storage.getReportById(m.lostReportId),
          storage.getReportById(m.foundReportId),
        ]);
        return sanitizeMatchForViewer(m, lostRep, foundRep, user.id, false);
      })
    );

    return NextResponse.json(
      {
        report: sanitizeReportForViewer(workflowResult.report, {
          viewerId: user.id,
        }),
        matchesFound: sanitizedMatches.length,
        matches: sanitizedMatches,
        events: workflowResult.events,
      },
      { status: 201 }
    );
  } catch (err) {
    return handleApiError(err, "Unable to create report.");
  }
}
