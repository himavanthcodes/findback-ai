import { NextResponse } from "next/server";
import {
  orchestrateDeleteReport,
  orchestrateUpdateReport,
} from "@/lib/agents/coordinator";
import {
  handleApiError,
  parseJsonBody,
  prepareValidatedUploadedImage,
  requireAuthenticatedUser,
  requireMutatingAuth,
} from "@/lib/api-helpers";
import { sameDemoCohort, sanitizeReportForViewer } from "@/lib/sanitize";
import { updateReportSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const report = await auth.storage.getReportById(id);
  if (!report) {
    return NextResponse.json({ error: "Report not found." }, { status: 404 });
  }
  if (
    report.userId !== auth.user.id ||
    !sameDemoCohort(
      { isDemo: auth.user.isDemo, demoWorkspaceId: auth.user.demoWorkspaceId },
      { isDemo: report.isDemo, demoWorkspaceId: report.demoWorkspaceId }
    )
  ) {
    return NextResponse.json(
      { error: "You are not authorized to access this private report." },
      { status: 403 }
    );
  }

  return NextResponse.json({
    report: sanitizeReportForViewer(report, { viewerId: auth.user.id }),
  });
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireMutatingAuth(req, {
    rateLimitKeyPrefix: "reports:update",
    maxRequests: 20,
    rateLimitMessage: "Too many edit requests. Please wait a moment.",
  });
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(
    req,
    updateReportSchema,
    "Invalid update input."
  );
  if (!parsed.ok) return parsed.response;

  const { id } = await context.params;
  const data = parsed.data;

  let newImage = null;
  if (data.imageAction === "replace") {
    if (!data.image) {
      return NextResponse.json(
        { error: "Replacement image payload is required." },
        { status: 400 }
      );
    }
    const prepared = await prepareValidatedUploadedImage(data.image);
    if (!prepared.ok) return prepared.response;
    newImage = prepared.image;
  }

  try {
    const result = await orchestrateUpdateReport({
      reportId: id,
      actorId: auth.user.id,
      actorDemoWorkspaceId: auth.user.demoWorkspaceId,
      action: data.action,
      patch: {
        ...(data.itemName !== undefined ? { itemName: data.itemName } : {}),
        ...(data.category !== undefined ? { category: data.category } : {}),
        ...(data.description !== undefined
          ? { description: data.description }
          : {}),
        ...(data.color !== undefined ? { color: data.color } : {}),
        ...(data.brand !== undefined ? { brand: data.brand } : {}),
        ...(data.location !== undefined ? { location: data.location } : {}),
        ...(data.eventDateTime !== undefined
          ? { eventDateTime: data.eventDateTime }
          : {}),
        ...(data.additionalInfo !== undefined
          ? { additionalInfo: data.additionalInfo }
          : {}),
        ...(data.privateCharacteristics !== undefined
          ? { privateCharacteristics: data.privateCharacteristics }
          : {}),
        ...(data.handoverInstructions !== undefined
          ? { handoverInstructions: data.handoverInstructions }
          : {}),
        ...(data.isSensitiveDocument !== undefined
          ? { isSensitiveDocument: data.isSensitiveDocument }
          : {}),
      },
      imageAction: data.imageAction,
      newImage,
      storage: auth.storage,
    });

    return NextResponse.json({
      report: sanitizeReportForViewer(result.report, {
        viewerId: auth.user.id,
      }),
      reanalyzed: result.reanalyzed,
      updatedMatches: result.updatedMatches,
    });
  } catch (err) {
    return handleApiError(err, "Unable to update report.");
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireMutatingAuth(req);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const res = await orchestrateDeleteReport({
      reportId: id,
      actorId: auth.user.id,
      actorDemoWorkspaceId: auth.user.demoWorkspaceId,
      storage: auth.storage,
    });
    return NextResponse.json({ ok: true, deletedMatches: res.deletedMatches });
  } catch (err) {
    return handleApiError(err, "Unable to delete report.");
  }
}
