import { afterEach, describe, expect, it } from "vitest";
import {
  evaluateVerificationDeterministically,
  generateDeterministicQuestions,
} from "@/lib/ai/deterministic";
import { verifySameOrigin } from "@/lib/auth/csrf";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { createSessionToken, verifySessionToken } from "@/lib/auth/session";
import { getStorage, PersistenceConfigurationError, resetStorageForTests } from "@/lib/storage";
import type { ReportRecord } from "@/lib/types";

function makeFoundReport(privateCharacteristics: string): ReportRecord {
  const now = new Date().toISOString();
  return {
    id: "rep_f1",
    userId: "user_finder",
    type: "found",
    itemName: "Black Sony Headphones",
    category: "electronics",
    description: "Found black Sony wireless headphones on library study table",
    color: "Black",
    brand: "Sony",
    location: "Main Library",
    eventDateTime: now,
    additionalInfo: "",
    privateCharacteristics,
    handoverInstructions: "Library Desk",
    isSensitiveDocument: false,
    imageId: null,
    imageMimeType: null,
    extractedAttributes: null,
    aiAnalysisStatus: "completed",
    aiErrorMessage: null,
    status: "potential_match",
    createdAt: now,
    updatedAt: now,
  };
}

describe("Verification question quality & conservative evaluation", () => {
  it("asks fewer non-leading questions when only one private clue exists and never leaks clues", () => {
    const found = makeFoundReport("Small scratch inside left earcup");
    const questions = generateDeterministicQuestions(found);

    expect(questions.length).toBe(1);
    expect(questions[0].prompt.toLowerCase()).not.toContain("scratch");
    expect(questions[0].prompt.toLowerCase()).not.toContain("earcup");
  });

  it("asks up to 3 distinct questions when multiple independent clues exist", () => {
    const found = makeFoundReport(
      "Green frog sticker on hinge; zippered mesh pouch with blue USB-C cable; initials M.K. under headband"
    );
    const questions = generateDeterministicQuestions(found);
    expect(questions.length).toBe(3);
  });

  it("rejects vague, incorrect, and public-listing-echo answers conservatively", () => {
    const found = makeFoundReport("Green frog sticker inside right hinge");
    const lost = makeFoundReport("");

    const vague = evaluateVerificationDeterministically(found, lost, [
      { questionId: "q_distinguishing", answer: "yes it is mine" },
    ]);
    expect(vague.recommendation).toBe("mismatch");

    const publicEcho = evaluateVerificationDeterministically(found, lost, [
      {
        questionId: "q_distinguishing",
        answer: "Black Sony wireless headphones found on library table",
      },
    ]);
    expect(publicEcho.recommendation).not.toBe("likely_owner");

    const partial = evaluateVerificationDeterministically(found, lost, [
      { questionId: "q_distinguishing", answer: "It has a green sticker" },
    ]);
    expect(["uncertain", "likely_owner"]).toContain(partial.recommendation);

    const correct = evaluateVerificationDeterministically(found, lost, [
      {
        questionId: "q_distinguishing",
        answer: "Green frog sticker inside right hinge",
      },
    ]);
    expect(correct.recommendation).toBe("likely_owner");
  });

  it("flags insufficient private evidence for human escalation", () => {
    const thinFound = makeFoundReport("scratch");
    const lost = makeFoundReport("");
    const res = evaluateVerificationDeterministically(thinFound, lost, [
      { questionId: "q_distinguishing", answer: "Small scratch on the side" },
    ]);
    expect(res.insufficientEvidence).toBe(true);
    expect(res.recommendation).not.toBe("likely_owner");
  });
});

describe("Security controls: session tampering, password hashing, CSRF, and production persistence", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    resetStorageForTests();
  });

  it("detects tampered session tokens and verifies scrypt password hashes", () => {
    const token = createSessionToken("user_123");
    expect(verifySessionToken(token)?.uid).toBe("user_123");

    const tampered = token.slice(0, -2) + "xx";
    expect(verifySessionToken(tampered)).toBeNull();

    const { hash, salt } = hashPassword("StrongPass2026!");
    expect(verifyPassword("StrongPass2026!", hash, salt)).toBe(true);
    expect(verifyPassword("WrongPass!", hash, salt)).toBe(false);
  });

  it("blocks cross-origin mutating requests via verifySameOrigin", () => {
    const badReq = new Request("https://findback.example.com/api/reports", {
      method: "POST",
      headers: {
        host: "findback.example.com",
        origin: "https://evil.attacker.example",
      },
    });
    expect(verifySameOrigin(badReq)?.status).toBe(403);

    const goodReq = new Request("https://findback.example.com/api/reports", {
      method: "POST",
      headers: {
        host: "findback.example.com",
        origin: "https://findback.example.com",
      },
    });
    expect(verifySameOrigin(goodReq)).toBeNull();
  });

  it("refuses silent local fallback in production when FIREBASE_PROJECT_ID is missing", () => {
    resetStorageForTests();
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.ALLOW_LOCAL_STORAGE_IN_PROD;

    expect(() => getStorage()).toThrow(PersistenceConfigurationError);
  });
});
