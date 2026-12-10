import sharp from "sharp";
import { MAX_STORED_IMAGE_BYTES } from "../config";

const GEMINI_THRESHOLD_BYTES = 180 * 1024; // 180 KB

export interface OptimizedImage {
  dataBase64: string;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  originalBytes: number;
  optimizedBytes: number;
  wasOptimized: boolean;
}

/**
 * Compresses uploaded images for persistent Firestore inline storage (< 1 MiB doc limit)
 * while preserving sharp visual detail for human review and Gemini Vision.
 */
export async function optimizeImageForStorage(
  dataBase64: string,
  mimeType: "image/jpeg" | "image/png" | "image/webp"
): Promise<OptimizedImage> {
  const inputBuf = Buffer.from(dataBase64, "base64");
  const originalBytes = inputBuf.length;

  if (originalBytes <= 350 * 1024) {
    return {
      dataBase64,
      mimeType,
      originalBytes,
      optimizedBytes: originalBytes,
      wasOptimized: false,
    };
  }

  for (const [maxDim, quality] of [
    [1200, 82],
    [960, 76],
    [768, 70],
  ] as const) {
    try {
      const outBuf = await sharp(inputBuf)
        .rotate()
        .resize({
          width: maxDim,
          height: maxDim,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality })
        .toBuffer();

      if (outBuf.length <= MAX_STORED_IMAGE_BYTES) {
        return {
          dataBase64: outBuf.toString("base64"),
          mimeType: "image/webp",
          originalBytes,
          optimizedBytes: outBuf.length,
          wasOptimized: true,
        };
      }
    } catch {
      break;
    }
  }

  if (originalBytes <= MAX_STORED_IMAGE_BYTES) {
    return {
      dataBase64,
      mimeType,
      originalBytes,
      optimizedBytes: originalBytes,
      wasOptimized: false,
    };
  }

  throw new Error(
    "Uploaded image is too large to compress below the 680 KB storage limit. Please upload a smaller photo."
  );
}

/**
 * Resizes and compresses images before sending them to Gemini multimodal APIs,
 * turning larger uploads into ~40-120 KB WebP payloads for fast inference.
 */
export async function optimizeImageForGemini(
  dataBase64: string,
  mimeType: string
): Promise<OptimizedImage> {
  const inputBuf = Buffer.from(dataBase64, "base64");
  const originalBytes = inputBuf.length;

  if (originalBytes <= GEMINI_THRESHOLD_BYTES) {
    return {
      dataBase64,
      mimeType: mimeType as "image/jpeg" | "image/png" | "image/webp",
      originalBytes,
      optimizedBytes: originalBytes,
      wasOptimized: false,
    };
  }

  try {
    const outBuf = await sharp(inputBuf)
      .rotate()
      .resize({
        width: 1024,
        height: 1024,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();

    if (outBuf.length < originalBytes) {
      return {
        dataBase64: outBuf.toString("base64"),
        mimeType: "image/webp",
        originalBytes,
        optimizedBytes: outBuf.length,
        wasOptimized: true,
      };
    }
  } catch {
    // Fall back to original image if sharp cannot decode
  }

  return {
    dataBase64,
    mimeType: mimeType as "image/jpeg" | "image/png" | "image/webp",
    originalBytes,
    optimizedBytes: originalBytes,
    wasOptimized: false,
  };
}
