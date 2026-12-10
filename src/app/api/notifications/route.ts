import { NextResponse } from "next/server";
import { z } from "zod";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { sameDemoCohort } from "@/lib/sanitize";
import { getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET() {
  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 }
    );
  }

  const allNotifications = await storage.listNotificationsForUser(user.id);
  const notifications = allNotifications.filter((n) =>
    sameDemoCohort(
      { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
      { isDemo: n.isDemo ?? user.isDemo, demoWorkspaceId: n.demoWorkspaceId }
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

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (parsed.data.markAll) {
    const marked = await storage.markAllNotificationsRead(
      user.id,
      Boolean(user.isDemo),
      user.demoWorkspaceId
    );
    return NextResponse.json({ ok: true, markedCount: marked });
  }

  if (parsed.data.id) {
    const updated = await storage.markNotificationRead(
      parsed.data.id,
      user.id,
      Boolean(user.isDemo),
      user.demoWorkspaceId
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
