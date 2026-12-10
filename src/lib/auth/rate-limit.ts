interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  const cutoff = now - windowMs;
  const bucket = buckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + windowMs - now) / 1000)
    );
    buckets.set(key, bucket);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  bucket.timestamps.push(now);
  buckets.set(key, bucket);

  // Periodic lightweight cleanup to keep memory bounded
  if (buckets.size > 2000) {
    for (const [k, b] of buckets.entries()) {
      if (b.timestamps.every((t) => t <= cutoff)) {
        buckets.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - bucket.timestamps.length),
    retryAfterSeconds: 0,
  };
}

import type { StorageAdapter } from "../storage/types";

export function resetRateLimitsForTests() {
  buckets.clear();
}

export async function checkServerlessRateLimit(
  storage: StorageAdapter,
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<RateLimitResult> {
  const mem = checkRateLimit(key, maxRequests, windowMs);
  if (!mem.allowed) return mem;
  if (typeof storage.consumeRateLimit === "function") {
    try {
      return await storage.consumeRateLimit(key, maxRequests, windowMs);
    } catch {
      return mem;
    }
  }
  return mem;
}
