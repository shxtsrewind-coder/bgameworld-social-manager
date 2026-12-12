import "server-only";

export const SHARED_MEDIA_BUCKET = "bgameworld-media";
export const SHARED_MEDIA_MAX_FILE_SIZE = 50 * 1024 * 1024;

const CONTENT_TYPES_BY_EXTENSION: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".avif": "image/avif",
};

export function sanitizeSharedMediaFilename(value: string): string {
  const baseName = value.split(/[\\/]/).pop()?.trim() || "";
  return baseName
    .replace(/[^\w.\-() ]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 180);
}

export function getSharedMediaFileDetails(filename: string) {
  const safeFilename = sanitizeSharedMediaFilename(filename);
  const extension = safeFilename.match(/\.[^.]+$/)?.[0]?.toLowerCase() || "";
  const mimeType = CONTENT_TYPES_BY_EXTENSION[extension];

  if (!safeFilename || !mimeType) return null;

  return {
    safeFilename,
    mimeType,
    mediaType: mimeType.startsWith("image/") ? "image" as const : "video" as const,
  };
}

export function isSharedMediaFeatureEnabled(): boolean {
  return process.env.SHARED_MEDIA_LIBRARY_ENABLED === "true";
}
