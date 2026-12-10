import { afterEach, describe, expect, it } from "vitest";
import {
  createFirestoreAuthProvider,
  parseServiceAccountJson,
  resolveVercelOidcToken,
  resolveWifConfig,
} from "@/lib/storage/firestore-auth";
import { getAppConfig } from "@/lib/config";

describe("Firestore server-only auth modes (WIF, Service Account JSON, ADC)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    const vercelCtxSymbol = Symbol.for("@vercel/request-context");
    delete (globalThis as unknown as Record<symbol, unknown>)[vercelCtxSymbol];
  });

  it("parses raw and base64 FIREBASE_SERVICE_ACCOUNT_JSON and normalizes escaped newlines", () => {
    const sample = {
      type: "service_account",
      project_id: "findback-ai-4163a",
      client_email: "findback-vercel@findback-ai-4163a.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\\nMOCKKEYDATA\\n-----END PRIVATE KEY-----\\n",
    };
    const rawParsed = parseServiceAccountJson(JSON.stringify(sample));
    expect(rawParsed.client_email).toBe(sample.client_email);
    expect(rawParsed.private_key).toContain("\nMOCKKEYDATA\n");
    expect(rawParsed.project_id).toBe("findback-ai-4163a");

    const b64 = Buffer.from(JSON.stringify(sample), "utf8").toString("base64");
    const b64Parsed = parseServiceAccountJson(b64);
    expect(b64Parsed.client_email).toBe(sample.client_email);

    expect(() => parseServiceAccountJson("{bad")).toThrow();
    expect(() =>
      parseServiceAccountJson(JSON.stringify({ client_email: "x@y.com" }))
    ).toThrow();
  });

  it("resolves Workload Identity Federation config from provider path or discrete vars", () => {
    const fromFull = resolveWifConfig({
      GCP_SERVICE_ACCOUNT_EMAIL:
        "findback-vercel@findback-ai-4163a.iam.gserviceaccount.com",
      GCP_WORKLOAD_IDENTITY_PROVIDER:
        "projects/123456789/locations/global/workloadIdentityPools/vercel-pool/providers/vercel-oidc",
    } as unknown as NodeJS.ProcessEnv);
    expect(fromFull?.audience).toBe(
      "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/vercel-pool/providers/vercel-oidc"
    );

    const fromDiscrete = resolveWifConfig({
      GCP_SERVICE_ACCOUNT_EMAIL:
        "findback-vercel@findback-ai-4163a.iam.gserviceaccount.com",
      GCP_PROJECT_NUMBER: "123456789",
      GCP_WORKLOAD_IDENTITY_POOL_ID: "vercel-pool",
      GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID: "vercel-oidc",
    } as unknown as NodeJS.ProcessEnv);
    expect(fromDiscrete?.audience).toBe(fromFull?.audience);
  });

  it("selects wif-vercel-oidc, service-account-json, or adc in priority order", () => {
    const wifProvider = createFirestoreAuthProvider({
      scopes: ["https://www.googleapis.com/auth/datastore"],
      env: {
        GCP_SERVICE_ACCOUNT_EMAIL:
          "findback-vercel@findback-ai-4163a.iam.gserviceaccount.com",
        GCP_WORKLOAD_IDENTITY_PROVIDER:
          "projects/123/locations/global/workloadIdentityPools/vercel/providers/oidc",
      } as unknown as NodeJS.ProcessEnv,
    });
    expect(wifProvider.mode).toBe("wif-vercel-oidc");

    const saProvider = createFirestoreAuthProvider({
      scopes: ["https://www.googleapis.com/auth/datastore"],
      env: {
        FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
          client_email:
            "findback-vercel@findback-ai-4163a.iam.gserviceaccount.com",
          private_key:
            "-----BEGIN PRIVATE KEY-----\nMOCKKEY\n-----END PRIVATE KEY-----\n",
        }),
      } as unknown as NodeJS.ProcessEnv,
    });
    expect(saProvider.mode).toBe("service-account-json");

    const adcProvider = createFirestoreAuthProvider({
      scopes: ["https://www.googleapis.com/auth/datastore"],
      env: {} as unknown as NodeJS.ProcessEnv,
    });
    expect(adcProvider.mode).toBe("adc");
  });

  it("resolves Vercel OIDC token from request context or VERCEL_OIDC_TOKEN fallback", async () => {
    const vercelCtxSymbol = Symbol.for("@vercel/request-context");
    (globalThis as unknown as Record<symbol, unknown>)[vercelCtxSymbol] = {
      get: () => ({ headers: { "x-vercel-oidc-token": "oidc.jwt.from.ctx" } }),
    };
    expect(await resolveVercelOidcToken({} as NodeJS.ProcessEnv)).toBe(
      "oidc.jwt.from.ctx"
    );

    delete (globalThis as unknown as Record<symbol, unknown>)[vercelCtxSymbol];
    expect(
      await resolveVercelOidcToken({
        VERCEL_OIDC_TOKEN: "oidc.jwt.from.env",
      } as unknown as NodeJS.ProcessEnv)
    ).toBe("oidc.jwt.from.env");
  });

  it("infers firebaseProjectId from FIREBASE_SERVICE_ACCOUNT_JSON if FIREBASE_PROJECT_ID is omitted", () => {
    delete process.env.FIREBASE_PROJECT_ID;
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
      project_id: "findback-ai-4163a",
      client_email: "findback-vercel@findback-ai-4163a.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nMOCK\n-----END PRIVATE KEY-----\n",
    });
    expect(getAppConfig().firebaseProjectId).toBe("findback-ai-4163a");
  });
});
