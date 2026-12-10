import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { getStorage } from "@/lib/storage";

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

  const report = await storage.getReportById(image.reportId);
  const isSensitive = image.isSensitive || Boolean(report?.isSensitiveDocument);

  if (isSensitive) {
    const user = await getAuthenticatedUser(storage);
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required to access restricted item image." },
        { status: 401 }
      );
    }

    const isOwner = user.id === image.ownerId;
    let isApprovedClaimant = false;
    if (!isOwner && report) {
      const claims = await storage.listClaimsForUser(user.id);
      isApprovedClaimant = claims.some(
        (c) =>
          c.claimantId === user.id &&
          (c.foundReportId === report.id || c.lostReportId === report.id) &&
          (c.status === "approved" || c.status === "recovered")
      );
    }

    if (!isOwner && !isApprovedClaimant) {
      return NextResponse.json(
        {
          error:
            "Access restricted: sensitive ID card or document images are protected until ownership is approved.",
        },
        { status: 403 }
      );
    }
  }

  const bytes = Buffer.from(image.dataBase64, "base64");
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "Content-Type": image.mimeType,
      "Content-Length": String(bytes.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isSensitive ? "private, no-store" : "private, max-age=300",
    },
  });
}
