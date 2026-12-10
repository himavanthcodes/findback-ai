import { NextResponse } from "next/server";
import { getAuthenticatedUser, toPublicUser } from "@/lib/auth/session";
import { sameDemoCohort } from "@/lib/sanitize";
import { ensureDemoUsersSeeded, getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET() {
  const storage = getStorage();
  await ensureDemoUsersSeeded(storage);

  const [user, demoUsers] = await Promise.all([
    getAuthenticatedUser(storage),
    storage.listDemoUsers(),
  ]);

  let unreadNotifications = 0;
  if (user) {
    const notifications = await storage.listNotificationsForUser(user.id);
    unreadNotifications = notifications.filter(
      (n) =>
        !n.read &&
        sameDemoCohort(
          { isDemo: user.isDemo, demoWorkspaceId: user.demoWorkspaceId },
          { isDemo: n.isDemo ?? user.isDemo, demoWorkspaceId: n.demoWorkspaceId }
        )
    ).length;
  }

  return NextResponse.json({
    user,
    unreadNotifications,
    demoAccounts: demoUsers.map((d) => toPublicUser(d)),
  });
}
