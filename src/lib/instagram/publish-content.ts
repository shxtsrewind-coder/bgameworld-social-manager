import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

const GRAPH_API = "https://graph.facebook.com/v27.0";
const BUCKET = "bgameworld-media";
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

const VIDEO_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
};

function removeLinks(value: string): string {
  return value
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/www\.\S+/gi, "")
    .replace(/\b[a-z0-9-]+\.(com|net|org|io|co|ng|app|dev)(\/\S*)?/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export class InstagramPublishError extends Error {
  readonly retryable: boolean;
  readonly uncertain: boolean;

  constructor(
    message: string,
    options: { retryable?: boolean; uncertain?: boolean } = {},
  ) {
    super(message);
    this.name = "InstagramPublishError";
    this.retryable = options.retryable ?? false;
    this.uncertain = options.uncertain ?? false;
  }
}

type GraphError = {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
  };
};

async function graphRequest(
  url: URL,
  token: string,
  init?: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new InstagramPublishError(
      "Could not reach Instagram. Check the account before retrying if publication may have started.",
      { uncertain: init?.method === "POST" },
    );
  }

  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  const graphError = result as GraphError;

  if (!response.ok || graphError.error) {
    const providerMessage =
      graphError.error?.message || `Instagram returned HTTP ${response.status}.`;
    const transient = graphError.error?.is_transient === true || response.status >= 500;

    throw new InstagramPublishError(
      providerMessage.slice(0, 1000),
      {
        retryable: transient && response.status < 500,
        uncertain: response.status >= 500 && init?.method === "POST",
      },
    );
  }

  return result;
}

async function waitForContainer(
  containerId: string,
  token: string,
): Promise<void> {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const url = new URL(`${GRAPH_API}/${encodeURIComponent(containerId)}`);
    url.searchParams.set("fields", "status_code,status");
    const result = await graphRequest(url, token);
    const status = result.status_code;

    if (status === "FINISHED") return;
    if (status === "ERROR" || status === "EXPIRED") {
      throw new InstagramPublishError(
        typeof result.status === "string"
          ? result.status.slice(0, 500)
          : "Instagram could not process this media.",
      );
    }

    if (status !== "IN_PROGRESS" && status !== "PUBLISHED") {
      throw new InstagramPublishError(
        "Instagram returned an unexpected media-processing status.",
      );
    }

    if (attempt < 14) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }
  }

  throw new InstagramPublishError(
    "Instagram is still processing this media. It has not been published; check the delivery before retrying.",
  );
}

/**
 * Publishes an existing legacy content row to the selected Instagram account.
 *
 * This adapter is intentionally not wired into a cron/worker yet. It does not
 * change content.status and does not touch the legacy Facebook queue.
 */
export async function publishInstagramContent({
  supabase,
  userId,
  contentId,
  socialAccountId,
  caption,
}: {
  supabase: SupabaseClient;
  userId: string;
  contentId: string;
  socialAccountId: string;
  caption?: string;
}): Promise<{ postId: string; mediaType: "image" | "video" }> {
  const token = process.env.META_SYSTEM_USER_ACCESS_TOKEN;
  if (!token) {
    throw new InstagramPublishError(
      "Instagram publishing is not configured on the server.",
    );
  }

  const { data: account, error: accountError } = await supabase
    .from("social_accounts")
    .select("id, platform, platform_account_id, is_connected")
    .eq("id", socialAccountId)
    .eq("user_id", userId)
    .eq("platform", "instagram")
    .eq("is_connected", true)
    .maybeSingle();

  if (accountError || !account?.platform_account_id) {
    throw new InstagramPublishError(
      "The selected Instagram account is not connected.",
    );
  }

  const { data: content, error: contentError } = await supabase
    .from("content")
    .select("id, title, caption, media_type, media_path")
    .eq("id", contentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (contentError || !content) {
    throw new InstagramPublishError(
      "Could not find this item in the existing content library.",
    );
  }

  if (
    !["image", "video"].includes(content.media_type) ||
    !content.media_path
  ) {
    throw new InstagramPublishError(
      "This item needs a valid image or video file before it can be sent to Instagram.",
    );
  }

  const mediaType = content.media_type as "image" | "video";
  const extension = content.media_path.split(".").pop()?.toLowerCase() || "";
  const mimeType =
    mediaType === "image"
      ? IMAGE_TYPES[extension]
      : VIDEO_TYPES[extension];

  if (!mimeType) {
    throw new InstagramPublishError(
      `Instagram does not support this ${mediaType} file format: ${extension}.`,
    );
  }

  const rawCaption =
    typeof caption === "string" && caption.trim()
      ? caption.trim()
      : content.caption?.trim() || "";

  const finalCaption = removeLinks(rawCaption).slice(0, 2200);
  if (!finalCaption) {
    throw new InstagramPublishError(
      "A caption is required before publishing.",
    );
  }

  // Check that the original stored object exists and is within conservative limits.
  const { data: media, error: mediaError } = await supabase.storage
    .from(BUCKET)
    .download(content.media_path);

  if (mediaError || !media) {
    throw new InstagramPublishError(
      "The original media file could not be retrieved from storage.",
      { retryable: true },
    );
  }

  const maxBytes = mediaType === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  if (media.size > maxBytes) {
    throw new InstagramPublishError(
      mediaType === "image"
        ? "Instagram images must be 8MB or smaller."
        : "This video exceeds the current 100MB safety limit for this publisher.",
    );
  }

  // Instagram fetches the media itself, so provide a temporary signed URL.
  const { data: signed, error: signedUrlError } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(content.media_path, SIGNED_URL_TTL_SECONDS);

  if (signedUrlError || !signed?.signedUrl) {
    throw new InstagramPublishError(
      "Could not create a temporary media URL for Instagram.",
      { retryable: true },
    );
  }

  const containerUrl = new URL(`${GRAPH_API}/${encodeURIComponent(account.platform_account_id)}/media`);
  const containerParams = new URLSearchParams({
    caption: finalCaption,
    access_token: token,
  });

  if (mediaType === "image") {
    containerParams.set("image_url", signed.signedUrl);
  } else {
    // Existing short-form videos are submitted as Reels.
    containerParams.set("media_type", "REELS");
    containerParams.set("video_url", signed.signedUrl);
    containerParams.set("share_to_feed", "true");
  }

  const container = await graphRequest(
    containerUrl,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: containerParams,
    },
  );

  const containerId = container.id;
  if (typeof containerId !== "string" || !containerId) {
    throw new InstagramPublishError(
      "Instagram did not return a media-container ID. Check the account before retrying.",
      { uncertain: true },
    );
  }

  await waitForContainer(containerId, token);

  const publishUrl = new URL(
    `${GRAPH_API}/${encodeURIComponent(account.platform_account_id)}/media_publish`,
  );
  const publishParams = new URLSearchParams({
    creation_id: containerId,
    access_token: token,
  });

  const published = await graphRequest(
    publishUrl,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: publishParams,
    },
  );

  if (typeof published.id !== "string" || !published.id) {
    throw new InstagramPublishError(
      "Instagram may have accepted the post but returned no publication ID. Reconcile the account before retrying.",
      { uncertain: true },
    );
  }

  return {
    postId: published.id,
    mediaType,
  };
}
