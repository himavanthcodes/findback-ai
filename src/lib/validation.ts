import { z } from "zod";
import { ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_SIZE_BYTES } from "./config";

export const itemCategorySchema = z.enum([
  "electronics",
  "id_cards_documents",
  "wallets_bags",
  "keys",
  "books_stationery",
  "accessories_clothing",
  "other",
]);

export const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(80, "Name cannot exceed 80 characters."),
  email: z
    .string()
    .trim()
    .email("Please enter a valid email address.")
    .max(120),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password is too long."),
});

export const loginSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
  password: z.string().min(1, "Password is required."),
});

export const imageUploadSchema = z
  .object({
    mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
    dataBase64: z.string().min(16, "Image data is invalid."),
  })
  .refine(
    (val) => {
      const approxBytes = Math.ceil((val.dataBase64.length * 3) / 4);
      return approxBytes <= MAX_IMAGE_SIZE_BYTES;
    },
    { message: "Image exceeds the 4 MB size limit." }
  );

const baseReportFields = {
  itemName: z
    .string()
    .trim()
    .min(2, "Item name must be at least 2 characters.")
    .max(100, "Item name cannot exceed 100 characters."),
  category: itemCategorySchema,
  description: z
    .string()
    .trim()
    .min(10, "Please provide a clear description (at least 10 characters).")
    .max(1500, "Description cannot exceed 1500 characters."),
  color: z
    .string()
    .trim()
    .min(2, "Color is required (or write 'unknown').")
    .max(50, "Color cannot exceed 50 characters."),
  brand: z.string().trim().max(60, "Brand cannot exceed 60 characters.").default(""),
  location: z
    .string()
    .trim()
    .min(3, "Location must be at least 3 characters.")
    .max(160, "Location cannot exceed 160 characters."),
  eventDateTime: z
    .string()
    .trim()
    .refine((val) => !Number.isNaN(Date.parse(val)), {
      message: "Please provide a valid date and time.",
    }),
  additionalInfo: z
    .string()
    .trim()
    .max(600, "Additional info cannot exceed 600 characters.")
    .default(""),
  image: imageUploadSchema.nullable().optional(),
};

export const createLostReportSchema = z.object({
  ...baseReportFields,
  type: z.literal("lost"),
});

export const createFoundReportSchema = z.object({
  ...baseReportFields,
  type: z.literal("found"),
  privateCharacteristics: z
    .string()
    .trim()
    .min(
      5,
      "Please enter private distinguishing characteristics so ownership can be verified."
    )
    .max(1000, "Private characteristics cannot exceed 1000 characters."),
  handoverInstructions: z
    .string()
    .trim()
    .min(
      5,
      "Please enter safe collection or handover instructions (e.g., Campus Security Desk)."
    )
    .max(500, "Handover instructions cannot exceed 500 characters."),
  isSensitiveDocument: z.boolean().optional(),
});

export const submitVerificationAnswersSchema = z.object({
  answers: z
    .array(
      z.object({
        questionId: z.string().trim().min(1),
        answer: z
          .string()
          .trim()
          .min(1, "Please answer all verification questions.")
          .max(400, "Answer is too long."),
      })
    )
    .min(1, "At least one answer is required."),
});

export const updateReportSchema = z.object({
  action: z.enum(["edit", "withdraw", "archive"]).default("edit"),
  itemName: z
    .string()
    .trim()
    .min(2, "Item name must be at least 2 characters.")
    .max(100)
    .optional(),
  category: itemCategorySchema.optional(),
  description: z
    .string()
    .trim()
    .min(10, "Description must be at least 10 characters.")
    .max(1500)
    .optional(),
  color: z.string().trim().min(2).max(50).optional(),
  brand: z.string().trim().max(60).optional(),
  location: z.string().trim().min(3).max(160).optional(),
  eventDateTime: z
    .string()
    .trim()
    .refine((val) => !Number.isNaN(Date.parse(val)), {
      message: "Please provide a valid date and time.",
    })
    .optional(),
  additionalInfo: z.string().trim().max(600).optional(),
  privateCharacteristics: z.string().trim().min(5).max(1000).optional(),
  handoverInstructions: z.string().trim().min(5).max(500).optional(),
  isSensitiveDocument: z.boolean().optional(),
  imageAction: z.enum(["keep", "remove", "replace"]).default("keep"),
  image: imageUploadSchema.nullable().optional(),
});

export const claimDecisionSchema = z.object({
  action: z.enum(["approve", "reject", "recover", "cancel"]),
  decisionNote: z.string().trim().max(400).optional(),
});

/**
 * Strip control characters and limit prompt-injection vectors while preserving user text.
 */
export function sanitizeUntrustedText(input: string, maxLength = 1500): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/<\/?user_report_data>/gi, "[redacted-tag]")
    .trim()
    .slice(0, maxLength);
}

/**
 * Validate raw uploaded image magic bytes match claimed MIME type.
 */
export function validateImageMagicBytes(
  base64Data: string,
  claimedMime: string
): boolean {
  try {
    const buf = Buffer.from(base64Data, "base64");
    if (buf.length < 12 || buf.length > MAX_IMAGE_SIZE_BYTES) return false;

    if (claimedMime === "image/jpeg") {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (claimedMime === "image/png") {
      return (
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47
      );
    }
    if (claimedMime === "image/webp") {
      return (
        buf.subarray(0, 4).toString("ascii") === "RIFF" &&
        buf.subarray(8, 12).toString("ascii") === "WEBP"
      );
    }
    return false;
  } catch {
    return false;
  }
}
