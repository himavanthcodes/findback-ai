import { describe, expect, it } from "vitest";
import { GeminiProvider, type GeminiClientLike } from "@/lib/ai/gemini";

describe("GeminiProvider resilience and fallback", () => {
  it("reports unconfigured cleanly when no API key is present", async () => {
    const provider = new GeminiProvider({ apiKey: "" });
    expect(provider.isConfigured()).toBe(false);
    const health = await provider.verifyModelHealth(true);
    expect(health.status).toBe("unconfigured");
  });

  it("retries transient 429 errors and succeeds", async () => {
    let calls = 0;
    const mockClient: GeminiClientLike = {
      interactions: {
        async create() {
          calls += 1;
          if (calls === 1) {
            const err = new Error("429 Rate limit exceeded") as Error & {
              status?: number;
            };
            err.status = 429;
            throw err;
          }
          return {
            output_text: JSON.stringify({ ok: true }),
          };
        },
      },
    };

    const provider = new GeminiProvider({
      apiKey: "test-key",
      primaryModel: "gemini-3.8-flash",
      fallbackModel: "gemini-3.5-flash-lite",
      client: mockClient,
    });

    const health = await provider.verifyModelHealth(true);
    expect(health.status).toBe("connected");
    expect(calls).toBe(2);
  });

  it("falls back to secondary model when primary model is unavailable", async () => {
    const triedModels: string[] = [];
    const mockClient: GeminiClientLike = {
      interactions: {
        async create(params) {
          triedModels.push(params.model);
          if (params.model === "gemini-3.8-flash") {
            const err = new Error("Model not found") as Error & {
              status?: number;
            };
            err.status = 404;
            throw err;
          }
          return {
            output_text: JSON.stringify({
              normalizedCategory: "electronics",
              objectType: "laptop",
              primaryColors: ["silver"],
              brand: "Apple",
              material: "aluminum",
              distinguishingCues: ["sticker"],
              suggestedSensitive: false,
              summary: "Silver Apple laptop",
            }),
          };
        },
      },
    };

    const provider = new GeminiProvider({
      apiKey: "test-key",
      primaryModel: "gemini-3.8-flash",
      fallbackModel: "gemini-3.5-flash-lite",
      client: mockClient,
    });

    const res = await provider.analyzeItem({
      itemName: "MacBook Air",
      category: "electronics",
      description: "Silver 13-inch laptop",
      color: "Silver",
      brand: "Apple",
      additionalInfo: "",
    });

    expect(triedModels).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
    expect(res.meta.usedFallback).toBe(true);
    expect(res.attributes.brand).toBe("Apple");
  });

  it("rejects malformed JSON schema responses without crashing", async () => {
    const mockClient: GeminiClientLike = {
      interactions: {
        async create() {
          return { output_text: "{not-valid-json" };
        },
      },
    };

    const provider = new GeminiProvider({
      apiKey: "test-key",
      primaryModel: "gemini-3.8-flash",
      fallbackModel: "gemini-3.5-flash-lite",
      client: mockClient,
    });

    await expect(
      provider.analyzeItem({
        itemName: "Keys",
        category: "keys",
        description: "Set of dorm keys on blue lanyard",
        color: "Blue",
        brand: "",
        additionalInfo: "",
      })
    ).rejects.toThrow();
  });
});
