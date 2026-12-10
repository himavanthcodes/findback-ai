import { NextResponse } from "next/server";
import { parseJsonBody } from "@/lib/api-helpers";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { hashPassword } from "@/lib/auth/password";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import {
  attachSessionCookie,
  createSessionToken,
  toPublicUser,
} from "@/lib/auth/session";
import { ensureDemoUsersSeeded, getStorage } from "@/lib/storage";
import { registerSchema } from "@/lib/validation";

export async function POST(req: Request) {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) return csrfErr;

  const ip = req.headers.get("x-forwarded-for") || "local";
  const limit = checkRateLimit(`auth:register:${ip}`, 10, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many registration attempts. Please wait a moment." },
      { status: 429 }
    );
  }

  const parsed = await parseJsonBody(req, registerSchema, "Invalid input.");
  if (!parsed.ok) return parsed.response;

  const storage = getStorage();
  await ensureDemoUsersSeeded(storage);

  const normalizedEmail = parsed.data.email.toLowerCase();
  const existing = await storage.findUserByEmail(normalizedEmail);
  if (existing) {
    return NextResponse.json(
      { error: "An account with this email already exists." },
      { status: 409 }
    );
  }

  const { hash, salt } = hashPassword(parsed.data.password);
  const user = await storage.createUser({
    id: `user_${crypto.randomUUID()}`,
    email: normalizedEmail,
    name: parsed.data.name,
    campusRole: "student",
    passwordHash: hash,
    passwordSalt: salt,
    createdAt: new Date().toISOString(),
  });

  const token = createSessionToken(user.id);
  const res = NextResponse.json({ user: toPublicUser(user) }, { status: 201 });
  attachSessionCookie(res, token, req);
  return res;
}
