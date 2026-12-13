import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptGoogleToken, encryptGoogleToken } from "@/lib/youtube/crypto";

const BUCKET = "bgameworld-media";
const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";
const MAX_VIDEO_BYTES = 256 * 1024 * 1024;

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

export class YouTubePublishError extends Error {
  readonly retryable: boolean;
  readonly uncertain: boolean;

  constructor(
    message: string,
    options: { retryable?: boolean; uncertain?: boolean } = {},
  ) {
    super(message);
    this.name = "YouTubePublishError";
    this.retryable = options.retryable ?? false;
    this.uncertain = options.uncertain ?? false;
  }
}

type YouTubeConnection = {
  youtube_channel_id: string;
  encrypted_access_token: string;
  encrypted_refresh_token: string | null;
  token_expires_at: string | null;
};

export async function getValidAccessToken(
  userId: string,
  channelId: string,
): Promise<string> {
  const admin = createAdminClient();
  const { data: connection, error } = await admin
    .from("youtube_connections")
    .select("youtube_channel_id, encrypted_access_token, encrypted_refresh_token, token_expires_at")
    .eq("user_id", userId)
    .eq("youtube_channel_id", channelId)
    .maybeSingle();

  if (error || !connection?.encrypted_access_token) {
    throw new YouTubePublishError(
      "The selected YouTube channel has no saved authorization.",
    );
  }

  const saved = connection as YouTubeConnection;
  const expiry = saved.token_expires_at
    ? new Date(saved.token_expires_at).getTime()
    : 0;

  if (expiry > Date.now() + 5 * 60 * 1000) {
    try {
      return decryptGoogleToken(saved.encrypted_access_token);
    } catch {
      throw new YouTubePublishError(
        "The saved YouTube access token could not be decrypted.",
      );
    }
  }

  if (!saved.encrypted_refresh_token) {
    throw new YouTubePublishError(
      "The YouTube access token has expired and no refresh token is saved. Reconnect the channel.",
    );
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new YouTubePublishError(
      "Google OAuth refresh is not configured on the server.",
    );
  }

  let refreshToken: string;
  try {
    refreshToken = decryptGoogleToken(saved.encrypted_refresh_token);
  } catch {
    throw new YouTubePublishError(
      "The saved YouTube refresh token could not be decrypted. Reconnect the channel.",
    );
  }

  let response: Response;
  try {
    response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new YouTubePublishError(
      "Google could not be reached to refresh the YouTube token.",
      { retryable: true },
    );
  }

  const refreshed = await response.json().catch(() => ({})) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  };

  if (!response.ok || typeof refreshed.access_token !== "string") {
    console.error("YouTube token refresh failed:", response.status, refreshed.error);
    throw new YouTubePublishError(
      "YouTube authorization needs attention. Reconnect the channel before publishing.",
    );
  }

  const nextExpiry = new Date(
    Date.now() + Number(refreshed.expires_in || 3600) * 1000,
  ).toISOString();

  const { error: updateError } = await admin
    .from("youtube_connections")
    .update({
      encrypted_access_token: encryptGoogleToken(refreshed.access_token),
      token_expires_at: nextExpiry,
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("youtube_channel_id", channelId);

  if (updateError) {
    console.error("Refreshed YouTube token could not be saved:", updateError);
    throw new YouTubePublishError(
      "YouTube authorization was refreshed but could not be safely saved. No upload was started.",
    );
  }

  return refreshed.access_token;
}

/**
 * Uploads an existing legacy video to the selected YouTube channel.
 * This function is intentionally not wired to a worker or cron yet.
 */
export async function publishYouTubeContent({
  supabase,
  userId,
  contentId,
  socialAccountId,
  title,
  description,
  privacyStatus = "private",
}: {
  supabase: SupabaseClient;
  userId: string;
  contentId: string;
  socialAccountId: string;
  title?: string;
  description?: string;
  privacyStatus?: "public" | "unlisted" | "private";
}): Promise<{ videoId: string }> {
  const { data: account, error: accountError } = await supabase
    .from("social_accounts")
    .select("id, platform, platform_account_id, is_connected")
    .eq("id", socialAccountId)
    .eq("user_id", userId)
    .eq("platform", "youtube")
    .eq("is_connected", true)
    .maybeSingle();

  if (accountError || !account?.platform_account_id) {
    throw new YouTubePublishError("The selected YouTube channel is not connected.");
  }

  const { data: content, error: contentError } = await supabase
    .from("content")
    .select("id, title, caption, description, media_type, media_path")
    .eq("id", contentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (contentError || !content) {
    throw new YouTubePublishError("Could not find this item in the existing content library.");
  }

  if (content.media_type !== "video" || !content.media_path) {
    throw new YouTubePublishError("YouTube publishing requires an existing video file.");
  }

  const extension = content.media_path.split(".").pop()?.toLowerCase() || "";
  const mimeType =
    extension === "mp4" ? "video/mp4" :
    extension === "mov" ? "video/quicktime" :
    extension === "m4v" ? "video/x-m4v" : "";

  if (!mimeType) {
    throw new YouTubePublishError(`Unsupported YouTube video format: ${extension}.`);
  }

  // Stream from Supabase Storage to YouTube; never buffer the video in memory.
  const { data: signed, error: signedUrlError } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(content.media_path, 60 * 60);

  if (signedUrlError || !signed?.signedUrl) {
    throw new YouTubePublishError("Could not create a temporary video URL from storage.", { retryable: true });
  }

  let headResponse: Response;
  try {
    headResponse = await fetch(signed.signedUrl, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(20000) });
  } catch {
    throw new YouTubePublishError("Could not inspect the original video in storage.", { retryable: true });
  }
  const mediaSize = Number(headResponse.headers.get("content-length") || 0);
  if (!headResponse.ok || !Number.isSafeInteger(mediaSize) || mediaSize <= 0) {
    throw new YouTubePublishError("Storage did not provide a valid video size; upload was not started.", { retryable: true });
  }
  if (mediaSize > MAX_VIDEO_BYTES) {
    throw new YouTubePublishError("The video exceeds the 256MB safety limit.");
  }

  const finalTitle = (title?.trim() || content.title?.trim() || "BGameWorld video")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 100);

  const rawDescription =
    description?.trim() ||
    content.caption?.trim() ||
    content.description?.trim() ||
    "";

  const finalDescription = removeLinks(rawDescription).slice(0, 5000);
  if (!finalDescription) {
    throw new YouTubePublishError("A video description is required before publishing.");
  }

  const accessToken = await getValidAccessToken(
    userId,
    account.platform_account_id,
  );

  const metadata = {
    snippet: {
      title: finalTitle,
      description: finalDescription,
      categoryId: "22",
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
    },
  };

  let sessionResponse: Response;
  try {
    sessionResponse = await fetch(
      `${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(mediaSize),
          "X-Upload-Content-Type": mimeType,
        },
        body: JSON.stringify(metadata),
        cache: "no-store",
        signal: AbortSignal.timeout(30000),
      },
    );
  } catch {
    throw new YouTubePublishError(
      "Could not start the YouTube upload session. No video bytes were sent.",
      { retryable: true },
    );
  }

  if (!sessionResponse.ok) {
    const message = (await sessionResponse.text()).slice(0, 800);
    throw new YouTubePublishError(
      `YouTube rejected the upload setup: ${message}`,
      { retryable: sessionResponse.status >= 500 },
    );
  }

  const uploadUrl = sessionResponse.headers.get("location");
  if (!uploadUrl) {
    throw new YouTubePublishError(
      "YouTube did not return a resumable upload URL.",
      { retryable: true },
    );
  }

  let mediaResponse: Response;
  try {
    mediaResponse = await fetch(signed.signedUrl, { cache: "no-store", signal: AbortSignal.timeout(30000) });
  } catch {
    throw new YouTubePublishError("Could not open the original video stream from storage.", { retryable: true });
  }
  if (!mediaResponse.ok || !mediaResponse.body) {
    throw new YouTubePublishError("Could not stream the original video from storage.", { retryable: true });
  }

  let uploadResponse: Response;
  try {
    uploadResponse = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mimeType, "Content-Length": String(mediaSize) },
      body: mediaResponse.body,
      duplex: "half",
      cache: "no-store",
      signal: AbortSignal.timeout(180000),
    } as RequestInit & { duplex: "half" });
  } catch {
    throw new YouTubePublishError(
      "The upload connection ended before confirmation. Check YouTube Studio before retrying.",
      { uncertain: true },
    );
  }

  const uploaded = await uploadResponse.json().catch(() => ({})) as {
    id?: string;
    error?: { message?: string };
  };

  if (!uploadResponse.ok || typeof uploaded.id !== "string" || !uploaded.id) {
    const message = uploaded.error?.message || `YouTube returned HTTP ${uploadResponse.status}.`;
    throw new YouTubePublishError(
      `YouTube upload was not confirmed: ${message}`,
      { uncertain: uploadResponse.status >= 500 },
    );
  }

  return { videoId: uploaded.id };
}
