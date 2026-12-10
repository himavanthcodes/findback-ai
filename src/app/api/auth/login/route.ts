import { NextResponse } from "next/server";
import { parseJsonBody } from "@/lib/api-helpers";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { verifyPassword } from "@/lib/auth/password";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import {
  attachDemoWorkspaceCookie,
  attachSessionCookie,
  createSessionToken,
  resolveOrCreateDemoWorkspaceId,
  toPublicUser,
} from "@/lib/auth/session";
import { ensureDemoUsersSeeded, getStorage } from "@/lib/storage";
import { loginSchema } from "@/lib/validation";

export async function POST(req: Request) {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) return csrfErr;

  const ip = req.headers.get("x-forwarded-for") || "local";
  const limit = checkRateLimit(`auth:login:${ip}`, 20, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many sign-in attempts. Please wait a moment." },
      { status: 429 }
    );
  }

  const parsed = await parseJsonBody(req, loginSchema, "Invalid credentials.");
  if (!parsed.ok) return parsed.response;

  const storage = getStorage();
  await ensureDemoUsersSeeded(storage);

  const user = await storage.findUserByEmail(parsed.data.email);
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash, user.passwordSalt)) {
    return NextResponse.json(
      { error: "Invalid email or password." },
      { status: 401 }
    );
  }

  const workspaceId = user.isDemo
    ? await resolveOrCreateDemoWorkspaceId()
    : undefined;
  const token = createSessionToken(user.id, workspaceId);
  const res = NextResponse.json({ user: toPublicUser(user, workspaceId) });
  attachSessionCookie(res, token, req);
  if (workspaceId) {
    attachDemoWorkspaceCookie(res, workspaceId, req);
  }
  return res;
}
