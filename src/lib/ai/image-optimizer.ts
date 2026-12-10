import sharp from "sharp";

const OPTIMIZE_THRESHOLD_BYTES = 200 * 1024; // 200 KB

export interface OptimizedImage {
  dataBase64: string;
  mimeType: string;
  originalBytes: number;
  optimizedBytes: number;
  wasOptimized: boolean;
}

/**
 * Resizes and compresses large images before sending them to Gemini multimodal APIs,
 * turning multi-megabyte PNGs into ~50-150 KB WebP payloads for fast inference.
 */
export async function optimizeImageForGemini(
  dataBase64: string,
  mimeType: string
): Promise<OptimizedImage> {
  const inputBuf = Buffer.from(dataBase64, "base64");
  const originalBytes = inputBuf.length;

  if (originalBytes <= OPTIMIZE_THRESHOLD_BYTES) {
    return {
      dataBase64,
      mimeType,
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
      .webp({ quality: 82 })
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
    mimeType,
    originalBytes,
    optimizedBytes: originalBytes,
    wasOptimized: false,
  };
}
