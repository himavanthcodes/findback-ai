import { NextResponse } from "next/server";
import { z } from "zod";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import {
  attachDemoWorkspaceCookie,
  attachSessionCookie,
  createSessionToken,
  resolveOrCreateDemoWorkspaceId,
  toPublicUser,
} from "@/lib/auth/session";
import { ensureDemoUsersSeeded, getStorage } from "@/lib/storage";

const demoSchema = z.object({
  email: z.string().trim().email(),
  resetWorkspace: z.boolean().optional(),
});

export async function POST(req: Request) {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) return csrfErr;

  const ip = req.headers.get("x-forwarded-for") || "local";
  const limit = checkRateLimit(`auth:demo:${ip}`, 30, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many demo switch requests." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = demoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid demo account email." }, { status: 400 });
  }

  const storage = getStorage();
  await ensureDemoUsersSeeded(storage);
  const user = await storage.findUserByEmail(parsed.data.email);

  if (!user || !user.isDemo) {
    return NextResponse.json(
      { error: "Only seeded campus demo accounts can be selected here." },
      { status: 403 }
    );
  }

  const workspaceId = parsed.data.resetWorkspace
    ? `ws_${crypto.randomUUID()}`
    : await resolveOrCreateDemoWorkspaceId();
  const token = createSessionToken(user.id, workspaceId);
  const res = NextResponse.json({ user: toPublicUser(user, workspaceId) });
  attachSessionCookie(res, token, req);
  attachDemoWorkspaceCookie(res, workspaceId, req);
  return res;
}
