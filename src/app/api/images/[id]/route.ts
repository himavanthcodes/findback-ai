import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { isReportEffectivelySensitive, sameDemoCohort } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";
import type { StorageAdapter } from "@/lib/storage/types";
import type { ImageRecord, PublicUser, ReportRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

async function checkImageAccessPermission(
  report: ReportRecord,
  image: ImageRecord,
  user: PublicUser | null,
  storage: StorageAdapter,
  isSensitive: boolean
): Promise<NextResponse | null> {
  const isOwner = Boolean(user && user.id === image.ownerId);

  if (report.isDemo || image.isDemo) {
    if (
      !user ||
      !sameDemoCohort(
        { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
        {
          isDemo: Boolean(report.isDemo || image.isDemo),
          demoWorkspaceId: report.demoWorkspaceId ?? image.demoWorkspaceId,
        }
      )
    ) {
      return NextResponse.json(
        { error: "Demo workspace isolation restricts access to this image." },
        { status: 403 }
      );
    }
  } else if (user?.isDemo) {
    return NextResponse.json(
      { error: "Demo accounts cannot view real campus user images." },
      { status: 403 }
    );
  }

  if (report.isArchived && !isOwner) {
    return NextResponse.json(
      { error: "Access restricted: archived report image is private." },
      { status: 403 }
    );
  }

  if (!isSensitive) return null;

  if (!user) {
    return NextResponse.json(
      { error: "Authentication required to access restricted item image." },
      { status: 401 }
    );
  }

  if (isOwner) return null;

  const claims = await storage.listClaimsForUser(user.id);
  const isApprovedClaimant = claims.some(
    (c) =>
      c.claimantId === user.id &&
      sameDemoCohort(
        { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
        { isDemo: c.isDemo, demoWorkspaceId: c.demoWorkspaceId }
      ) &&
      (c.foundReportId === report.id || c.lostReportId === report.id) &&
      (c.status === "approved" || c.status === "recovered")
  );

  if (!isApprovedClaimant) {
    return NextResponse.json(
      {
        error:
          "Access restricted: sensitive ID card or document images are protected until ownership is approved.",
      },
      { status: 403 }
    );
  }

  return null;
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const storage = getStorage();
  const { id } = await context.params;

  const image = await storage.getImageById(id);
  if (!image) {
    return NextResponse.json({ error: "Image not found." }, { status: 404 });
  }

  const [report, user] = await Promise.all([
    storage.getReportById(image.reportId),
    getAuthenticatedUser(storage),
  ]);

  if (!report) {
    return NextResponse.json({ error: "Image report not found." }, { status: 404 });
  }

  const isSensitive =
    image.isSensitive || isReportEffectivelySensitive(report);
  const denied = await checkImageAccessPermission(
    report,
    image,
    user,
    storage,
    isSensitive
  );
  if (denied) return denied;

  const bytes = Buffer.from(image.dataBase64, "base64");
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": image.mimeType,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isSensitive || report.isDemo ? "private, no-store" : "private, max-age=300",
    },
  });
}
