import { NextResponse } from "next/server";
import {
  orchestrateDeleteReport,
  orchestrateUpdateReport,
  WorkflowError,
} from "@/lib/agents/coordinator";
import { optimizeImageForStorage } from "@/lib/ai/image-optimizer";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sameDemoCohort, sanitizeReportForViewer } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";
import { updateReportSchema, validateImageMagicBytes } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const { id } = await context.params;
  const report = await storage.getReportById(id);
  if (!report) {
    return NextResponse.json({ error: "Report not found." }, { status: 404 });
  }
  if (
    report.userId !== user.id ||
    !sameDemoCohort(
      { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
      { isDemo: report.isDemo, demoWorkspaceId: report.demoWorkspaceId }
    )
  ) {
    return NextResponse.json(
      { error: "You are not authorized to access this private report." },
      { status: 403 }
    );
  }

  return NextResponse.json({
    report: sanitizeReportForViewer(report, { viewerId: user.id }),
  });
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) return csrfErr;

  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const rate = checkRateLimit(`reports:update:${user.id}`, 20, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many edit requests. Please wait a moment." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = updateReportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid update input." },
      { status: 400 }
    );
  }

  const { id } = await context.params;
  const data = parsed.data;

  let newImage:
    | {
        mimeType: "image/jpeg" | "image/png" | "image/webp";
        dataBase64: string;
        sizeBytes: number;
      }
    | null = null;

  if (data.imageAction === "replace") {
    if (!data.image) {
      return NextResponse.json(
        { error: "Replacement image payload is required." },
        { status: 400 }
      );
    }
    const validMagic = validateImageMagicBytes(
      data.image.dataBase64,
      data.image.mimeType
    );
    if (!validMagic) {
      return NextResponse.json(
        { error: "Uploaded image failed security validation." },
        { status: 400 }
      );
    }
    try {
      const optimized = await optimizeImageForStorage(
        data.image.dataBase64,
        data.image.mimeType
      );
      newImage = {
        mimeType: optimized.mimeType,
        dataBase64: optimized.dataBase64,
        sizeBytes: optimized.optimizedBytes,
      };
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Unable to process image.",
        },
        { status: 400 }
      );
    }
  }

  try {
    const result = await orchestrateUpdateReport({
      reportId: id,
      actorId: user.id,
      actorDemoWorkspaceId: user.demoWorkspaceId,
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
      storage,
    });

    return NextResponse.json({
      report: sanitizeReportForViewer(result.report, { viewerId: user.id }),
      reanalyzed: result.reanalyzed,
      updatedMatches: result.updatedMatches,
    });
  } catch (err) {
    if (err instanceof WorkflowError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Unable to update report." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) return csrfErr;

  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const { id } = await context.params;
  try {
    const res = await orchestrateDeleteReport({
      reportId: id,
      actorId: user.id,
      actorDemoWorkspaceId: user.demoWorkspaceId,
      storage,
    });
    return NextResponse.json({ ok: true, deletedMatches: res.deletedMatches });
  } catch (err) {
    if (err instanceof WorkflowError) {
      return NextResponse.json(
        { error: err.message },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: "Unable to delete report." },
      { status: 500 }
    );
  }
}
