export interface ClientPreparedImage {
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  dataBase64: string;
  previewUrl: string;
  fileName: string;
}

const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const COMPRESS_THRESHOLD_BYTES = 200 * 1024;
const MAX_IMAGE_DIM = 1024;

/**
 * Validates type and size of a browser-selected image File and compresses oversized photos
 * in-browser via Canvas before uploading to the API.
 */
export async function readAndCompressImageFile(
  file: File
): Promise<ClientPreparedImage> {
  if (
    !ALLOWED_IMAGE_MIMES.includes(
      file.type as (typeof ALLOWED_IMAGE_MIMES)[number]
    )
  ) {
    throw new Error("Please upload a JPEG, PNG, or WebP photograph.");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("Photograph must be 4 MB or smaller.");
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Unable to read image file."));
    reader.readAsDataURL(file);
  });

  return new Promise<ClientPreparedImage>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let width = img.naturalWidth || MAX_IMAGE_DIM;
      let height = img.naturalHeight || MAX_IMAGE_DIM;
      if (width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
        const scale = Math.min(MAX_IMAGE_DIM / width, MAX_IMAGE_DIM / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");

      if (
        ctx &&
        (file.size > COMPRESS_THRESHOLD_BYTES || width !== img.naturalWidth)
      ) {
        ctx.drawImage(img, 0, 0, width, height);
        const compressedUrl = canvas.toDataURL("image/jpeg", 0.84);
        const commaIdx = compressedUrl.indexOf(",");
        if (commaIdx !== -1) {
          resolve({
            mimeType: "image/jpeg",
            dataBase64: compressedUrl.slice(commaIdx + 1),
            previewUrl: compressedUrl,
            fileName: file.name,
          });
          return;
        }
      }

      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx === -1) {
        reject(new Error("Unable to read image file."));
        return;
      }
      resolve({
        mimeType: file.type as "image/jpeg" | "image/png" | "image/webp",
        dataBase64: dataUrl.slice(commaIdx + 1),
        previewUrl: dataUrl,
        fileName: file.name,
      });
    };
    img.onerror = () => reject(new Error("Unable to decode selected image."));
    img.src = dataUrl;
  });
}
