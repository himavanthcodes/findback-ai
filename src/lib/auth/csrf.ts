import { NextResponse } from "next/server";

/**
 * Verifies same-origin for mutating requests (CSRF defense-in-depth alongside SameSite=Lax cookies).
 * Allows requests without an Origin header (e.g. non-browser API tests) while blocking mismatched browser origins.
 */
export function verifySameOrigin(req: Request): NextResponse | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;

  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!host) return null;

  try {
    const originHost = new URL(origin).host;
    if (originHost !== host) {
      return NextResponse.json(
        { error: "Cross-origin request rejected." },
        { status: 403 }
      );
    }
  } catch {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403 }
    );
  }
  return null;
}
