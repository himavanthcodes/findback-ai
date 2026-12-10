import {
  ExternalAccountClient,
  GoogleAuth,
  type AuthClient,
} from "google-auth-library";

export type FirestoreAuthMode =
  | "wif-vercel-oidc"
  | "service-account-json"
  | "adc";

export interface ParsedServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
}

export interface WifConfig {
  audience: string;
  serviceAccountEmail: string;
}

/**
 * Parses FIREBASE_SERVICE_ACCOUNT_JSON from raw JSON or base64-encoded JSON.
 * Normalizes escaped newlines in private_key without ever logging credentials.
 */
export function parseServiceAccountJson(raw: string): ParsedServiceAccount {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is empty.");
  }

  let jsonText = trimmed;
  if (!trimmed.startsWith("{")) {
    try {
      jsonText = Buffer.from(trimmed, "base64").toString("utf8").trim();
    } catch {
      throw new Error(
        "FIREBASE_SERVICE_ACCOUNT_JSON is neither valid JSON nor base64 JSON."
      );
    }
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonText) as Record<string, unknown>;
  } catch {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON contains invalid JSON.");
  }

  const clientEmail =
    typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const rawKey =
    typeof parsed.private_key === "string" ? parsed.private_key : "";
  const privateKey = rawKey.replace(/\\n/g, "\n");
  const projectId =
    typeof parsed.project_id === "string" ? parsed.project_id.trim() : undefined;

  if (!clientEmail || !privateKey.includes("BEGIN PRIVATE KEY")) {
    throw new Error(
      "FIREBASE_SERVICE_ACCOUNT_JSON is missing required client_email or private_key fields."
    );
  }

  return {
    client_email: clientEmail,
    private_key: privateKey,
    project_id: projectId,
  };
}

/**
 * Resolves GCP Workload Identity Federation config from environment variables.
 * Supports either full GCP_WORKLOAD_IDENTITY_PROVIDER resource name or
 * discrete GCP_PROJECT_NUMBER + GCP_WORKLOAD_IDENTITY_POOL_ID + GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID.
 */
export function resolveWifConfig(
  env: NodeJS.ProcessEnv = process.env
): WifConfig | null {
  const serviceAccountEmail = env.GCP_SERVICE_ACCOUNT_EMAIL?.trim() || "";
  if (!serviceAccountEmail) return null;

  let providerPath = env.GCP_WORKLOAD_IDENTITY_PROVIDER?.trim() || "";
  if (!providerPath) {
    const projectNumber = env.GCP_PROJECT_NUMBER?.trim() || "";
    const poolId = env.GCP_WORKLOAD_IDENTITY_POOL_ID?.trim() || "";
    const providerId =
      env.GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID?.trim() || "";
    if (projectNumber && poolId && providerId) {
      providerPath = `projects/${projectNumber}/locations/global/workloadIdentityPools/${poolId}/providers/${providerId}`;
    }
  }

  if (!providerPath) return null;

  const audience = providerPath.startsWith("//iam.googleapis.com/")
    ? providerPath
    : `//iam.googleapis.com/${providerPath.replace(/^\/+/, "")}`;

  return {
    audience,
    serviceAccountEmail,
  };
}

/**
 * Resolves a Vercel OIDC token from Vercel's request context symbol, Next.js request headers,
 * or VERCEL_OIDC_TOKEN environment variable.
 */
export async function resolveVercelOidcToken(
  env: NodeJS.ProcessEnv = process.env
): Promise<string> {
  // 1. Vercel request context symbol (populated automatically in Vercel Node.js Functions)
  const vercelCtxSymbol = Symbol.for("@vercel/request-context");
  const globalStore = globalThis as unknown as Record<
    symbol,
    { get?: () => { headers?: Record<string, string | undefined> } } | undefined
  >;
  const ctxHeaders = globalStore[vercelCtxSymbol]?.get?.()?.headers;
  const ctxToken = ctxHeaders?.["x-vercel-oidc-token"];
  if (typeof ctxToken === "string" && ctxToken.trim()) {
    return ctxToken.trim();
  }

  // 2. Next.js request headers fallback (when invoked inside a Next.js route handler)
  try {
    const { headers } = await import("next/headers");
    const hdrs = await headers();
    const headerToken = hdrs.get("x-vercel-oidc-token");
    if (headerToken && headerToken.trim()) {
      return headerToken.trim();
    }
  } catch {
    // Not inside a Next.js request context (e.g. unit test or CLI script)
  }

  // 3. Environment variable fallback (vercel env pull / vercel dev)
  const envToken = env.VERCEL_OIDC_TOKEN?.trim();
  if (envToken) {
    return envToken;
  }

  throw new Error(
    "Vercel OIDC token unavailable for GCP Workload Identity Federation. Ensure OIDC is enabled on Vercel or configure FIREBASE_SERVICE_ACCOUNT_JSON."
  );
}

export interface FirestoreAuthProvider {
  mode: FirestoreAuthMode;
  getAccessToken(): Promise<string>;
}

/**
 * Builds the appropriate server-side Google auth provider for Firestore:
 * 1. Workload Identity Federation via Vercel OIDC (zero static keys)
 * 2. FIREBASE_SERVICE_ACCOUNT_JSON (server-only JSON credentials)
 * 3. Application Default Credentials (local gcloud ADC or Cloud Run service identity)
 */
export function createFirestoreAuthProvider(options: {
  scopes: string[];
  env?: NodeJS.ProcessEnv;
  oidcTokenSupplier?: () => Promise<string>;
}): FirestoreAuthProvider {
  const env = options.env ?? process.env;
  const wifConfig = resolveWifConfig(env);

  if (wifConfig) {
    const client = ExternalAccountClient.fromJSON({
      type: "external_account",
      audience: wifConfig.audience,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      token_url: "https://sts.googleapis.com/v1/token",
      service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(
        wifConfig.serviceAccountEmail
      )}:generateAccessToken`,
      subject_token_supplier: {
        getSubjectToken: async () =>
          options.oidcTokenSupplier
            ? options.oidcTokenSupplier()
            : resolveVercelOidcToken(env),
      },
    });

    if (!client) {
      throw new Error(
        "Unable to initialize GCP Workload Identity Federation ExternalAccountClient."
      );
    }
    client.scopes = options.scopes;

    return {
      mode: "wif-vercel-oidc",
      async getAccessToken(): Promise<string> {
        const tokenResponse = await client.getAccessToken();
        const token =
          typeof tokenResponse === "string"
            ? tokenResponse
            : tokenResponse?.token;
        if (!token) {
          throw new Error(
            "Unable to exchange Vercel OIDC token for GCP Firestore access token."
          );
        }
        return token;
      },
    };
  }

  const rawSaJson = env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawSaJson) {
    const credentials = parseServiceAccountJson(rawSaJson);
    const auth = new GoogleAuth({
      credentials,
      scopes: options.scopes,
    });
    return {
      mode: "service-account-json",
      async getAccessToken(): Promise<string> {
        const client = (await auth.getClient()) as AuthClient;
        const tokenResponse = await client.getAccessToken();
        const token =
          typeof tokenResponse === "string"
            ? tokenResponse
            : tokenResponse?.token;
        if (!token) {
          throw new Error(
            "Unable to acquire Firestore access token from FIREBASE_SERVICE_ACCOUNT_JSON."
          );
        }
        return token;
      },
    };
  }

  // Default: Local ADC or Cloud Run service account identity
  const auth = new GoogleAuth({ scopes: options.scopes });
  return {
    mode: "adc",
    async getAccessToken(): Promise<string> {
      const client = (await auth.getClient()) as AuthClient;
      const tokenResponse = await client.getAccessToken();
      const token =
        typeof tokenResponse === "string"
          ? tokenResponse
          : tokenResponse?.token;
      if (!token) {
        throw new Error(
          "Unable to acquire Google Cloud access token for Firestore via ADC."
        );
      }
      return token;
    },
  };
}
