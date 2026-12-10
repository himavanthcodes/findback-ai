import { NextResponse } from "next/server";
import type { z } from "zod";
import { WorkflowError } from "./agents/coordinator";
import { optimizeImageForStorage } from "./ai/image-optimizer";
import { verifySameOrigin } from "./auth/csrf";
import { checkRateLimit } from "./auth/rate-limit";
import { getAuthenticatedUser } from "./auth/session";
import { getStorage, PersistenceConfigurationError } from "./storage";
import type { StorageAdapter } from "./storage/types";
import type { PublicUser } from "./types";
import { validateImageMagicBytes } from "./validation";
import { WorkflowTransactionError } from "./workflow-transitions";

export interface AuthGuardSuccess {
  ok: true;
  user: PublicUser;
  storage: StorageAdapter;
}

export interface AuthGuardFailure {
  ok: false;
  response: NextResponse;
}

/**
 * Authenticates the caller on the server and returns the active storage adapter.
 */
export async function requireAuthenticatedUser(
  authMessage = "Authentication required."
): Promise<AuthGuardSuccess | AuthGuardFailure> {
  const storage = getStorage();
  const user = await getAuthenticatedUser(storage);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: authMessage }, { status: 401 }),
    };
  }
  return { ok: true, user, storage };
}

/**
 * Enforces same-origin CSRF validation, server session authentication,
 * and optional sliding-window rate limiting for mutating API routes.
 */
export async function requireMutatingAuth(
  req: Request,
  options?: {
    authMessage?: string;
    rateLimitKeyPrefix?: string;
    maxRequests?: number;
    windowMs?: number;
    rateLimitMessage?: string;
  }
): Promise<AuthGuardSuccess | AuthGuardFailure> {
  const csrfErr = verifySameOrigin(req);
  if (csrfErr) {
    return { ok: false, response: csrfErr };
  }

  const auth = await requireAuthenticatedUser(options?.authMessage);
  if (!auth.ok) return auth;

  if (options?.rateLimitKeyPrefix) {
    const rate = checkRateLimit(
      `${options.rateLimitKeyPrefix}:${auth.user.id}`,
      options.maxRequests ?? 20,
      options.windowMs ?? 60_000
    );
    if (!rate.allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error:
              options.rateLimitMessage ||
              `Rate limit reached. Retry in ${rate.retryAfterSeconds}s.`,
          },
          { status: 429 }
        ),
      };
    }
  }

  return auth;
}

/**
 * Parses a JSON request body and validates it cleanly against a Zod schema.
 */
export async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T>,
  fallbackValidationError = "Invalid request input."
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON payload." },
        { status: 400 }
      ),
    };
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: parsed.error.issues[0]?.message || fallbackValidationError,
          issues: parsed.error.issues,
        },
        { status: 400 }
      ),
    };
  }

  return { ok: true, data: parsed.data };
}

/**
 * Maps domain workflow, persistence, and unexpected errors into safe HTTP JSON responses.
 */
export function handleApiError(err: unknown, fallbackMessage: string): NextResponse {
  if (err instanceof WorkflowError || err instanceof WorkflowTransactionError) {
    return NextResponse.json({ error: err.message }, { status: err.statusCode });
  }
  if (err instanceof PersistenceConfigurationError) {
    return NextResponse.json({ error: err.message }, { status: 503 });
  }
  return NextResponse.json({ error: fallbackMessage }, { status: 500 });
}

export interface ValidatedUploadImage {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  dataBase64: string;
  sizeBytes: number;
}

/**
 * Validates raw magic bytes and optimizes an uploaded image for persistent storage.
 */
export async function prepareValidatedUploadedImage(image: {
  dataBase64: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
}): Promise<
  { ok: true; image: ValidatedUploadImage } | { ok: false; response: NextResponse }
> {
  const validMagic = validateImageMagicBytes(image.dataBase64, image.mimeType);
  if (!validMagic) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            "Uploaded image failed security validation (unsupported or corrupted file signature).",
        },
        { status: 400 }
      ),
    };
  }

  try {
    const optimized = await optimizeImageForStorage(
      image.dataBase64,
      image.mimeType
    );
    return {
      ok: true,
      image: {
        mimeType: optimized.mimeType,
        dataBase64: optimized.dataBase64,
        sizeBytes: optimized.optimizedBytes,
      },
    };
  } catch (err) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to process uploaded image safely.",
        },
        { status: 400 }
      ),
    };
  }
}
