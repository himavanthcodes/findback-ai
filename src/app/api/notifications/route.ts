import { NextResponse } from "next/server";
import { z } from "zod";
import {
  parseJsonBody,
  requireAuthenticatedUser,
  requireMutatingAuth,
} from "@/lib/api-helpers";
import { sameDemoCohort } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAuthenticatedUser();
  if (!auth.ok) return auth.response;

  const allNotifications = await auth.storage.listNotificationsForUser(
    auth.user.id
  );
  const notifications = allNotifications.filter((n) =>
    sameDemoCohort(
      {
        isDemo: auth.user.isDemo,
        demoWorkspaceId: auth.user.demoWorkspaceId,
      },
      {
        isDemo: n.isDemo ?? auth.user.isDemo,
        demoWorkspaceId: n.demoWorkspaceId,
      }
    )
  );
  const unreadCount = notifications.filter((n) => !n.read).length;

  return NextResponse.json({ notifications, unreadCount });
}

const patchSchema = z.object({
  id: z.string().trim().min(1).optional(),
  markAll: z.boolean().optional(),
});

export async function PATCH(req: Request) {
  const auth = await requireMutatingAuth(req);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(req, patchSchema, "Invalid request.");
  if (!parsed.ok) return parsed.response;

  if (parsed.data.markAll) {
    const marked = await auth.storage.markAllNotificationsRead(
      auth.user.id,
      Boolean(auth.user.isDemo),
      auth.user.demoWorkspaceId
    );
    return NextResponse.json({ ok: true, markedCount: marked });
  }

  if (parsed.data.id) {
    const updated = await auth.storage.markNotificationRead(
      parsed.data.id,
      auth.user.id,
      Boolean(auth.user.isDemo),
      auth.user.demoWorkspaceId
    );
    if (!updated) {
      return NextResponse.json(
        { error: "Notification not found." },
        { status: 404 }
      );
    }
    return NextResponse.json({ notification: updated });
  }

  return NextResponse.json(
    { error: "Specify notification id or markAll: true." },
    { status: 400 }
  );
}
