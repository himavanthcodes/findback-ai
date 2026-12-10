import crypto from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getAppConfig } from "../config";
import { ensureDemoUsersSeeded, getStorage } from "../storage";
import type { StorageAdapter } from "../storage/types";
import type { PublicUser, UserRecord } from "../types";

export const SESSION_COOKIE_NAME = "findback_session";
export const DEMO_WORKSPACE_COOKIE_NAME = "findback_demo_ws";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

interface SessionPayload {
  uid: string;
  dws?: string;
  exp: number;
}

function getSecret(): string {
  const cfg = getAppConfig();
  if (!cfg.authSecret) {
    throw new Error(
      "AUTH_SECRET environment variable must be configured in production."
    );
  }
  return cfg.authSecret;
}

function signPayload(encodedPayload: string): string {
  return crypto
    .createHmac("sha256", getSecret())
    .update(encodedPayload)
    .digest("base64url");
}

export function createSessionToken(
  userId: string,
  demoWorkspaceId?: string
): string {
  const payload: SessionPayload = {
    uid: userId,
    ...(demoWorkspaceId ? { dws: demoWorkspaceId } : {}),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = signPayload(encoded);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = signPayload(encoded);
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (
      sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return null;
    }
    const decoded = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as SessionPayload;
    if (!decoded.uid || typeof decoded.exp !== "number") return null;
    if (decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function toPublicUser(
  user: UserRecord,
  demoWorkspaceId?: string
): PublicUser {
  const isDemo = Boolean(user.isDemo);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    campusRole: user.campusRole,
    isDemo,
    ...(isDemo && (demoWorkspaceId || user.demoWorkspaceId)
      ? { demoWorkspaceId: demoWorkspaceId || user.demoWorkspaceId }
      : {}),
  };
}

export function createSignedDemoWorkspaceCookieValue(workspaceId: string): string {
  return `${workspaceId}.${signPayload(workspaceId)}`;
}

export function verifySignedDemoWorkspaceCookieValue(raw?: string): string | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [wsId, sig] = parts;
  if (!wsId || !wsId.startsWith("ws_")) return null;
  try {
    const expected = signPayload(wsId);
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    return wsId;
  } catch {
    return null;
  }
}

export async function resolveOrCreateDemoWorkspaceId(): Promise<string> {
  const cookieStore = await cookies();
  const existingRaw = cookieStore.get(DEMO_WORKSPACE_COOKIE_NAME)?.value;
  const verified = verifySignedDemoWorkspaceCookieValue(existingRaw);
  return verified ?? `ws_${crypto.randomUUID()}`;
}

export function attachDemoWorkspaceCookie(
  res: NextResponse,
  workspaceId: string,
  req?: Request
): void {
  res.cookies.set(
    DEMO_WORKSPACE_COOKIE_NAME,
    createSignedDemoWorkspaceCookieValue(workspaceId),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: shouldUseSecureCookie(req),
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
    }
  );
}

function shouldUseSecureCookie(req?: Request): boolean {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  if (req) {
    const proto = req.headers.get("x-forwarded-proto");
    if (proto) return proto.split(",")[0].trim() === "https";
    try {
      return new URL(req.url).protocol === "https:";
    } catch {
      return false;
    }
  }
  return false;
}

export function attachSessionCookie(
  res: NextResponse,
  token: string,
  req?: Request
): void {
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(req),
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(res: NextResponse, req?: Request): void {
  res.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(req),
    path: "/",
    maxAge: 0,
  });
}

export async function getAuthenticatedUser(
  storage: StorageAdapter = getStorage()
): Promise<PublicUser | null> {
  await ensureDemoUsersSeeded(storage);
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  const user = await storage.findUserById(payload.uid);
  if (!user) return null;
  if (user.isDemo) {
    const cookieWs = verifySignedDemoWorkspaceCookieValue(
      cookieStore.get(DEMO_WORKSPACE_COOKIE_NAME)?.value
    );
    return toPublicUser(user, payload.dws || cookieWs || undefined);
  }
  return toPublicUser(user);
}
