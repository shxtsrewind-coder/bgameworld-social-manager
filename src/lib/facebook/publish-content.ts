
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

const GRAPH_API = "https://graph.facebook.com/v27.0";
const BUCKET = "bgameworld-media";

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

const VIDEO_TYPES: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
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

export class FacebookPublishError extends Error {
  public readonly retryable: boolean;
  public readonly uncertain: boolean;

  constructor(
    message: string,
    options: { retryable?: boolean; uncertain?: boolean } = {},
  ) {
    super(message);
    this.name = "FacebookPublishError";
    this.retryable = options.retryable ?? false;
    this.uncertain = options.uncertain ?? false;
  }
}

async function releaseLock(
  supabase: SupabaseClient,
  userId: string,
  contentId: string,
): Promise<boolean> {
  const { data, error } = await supabase.rpc(
    "release_facebook_publish_lock",
    {
      p_user_id: userId,
      p_content_id: contentId,
    },
  );

  if (error) {
    console.error("Could not release Facebook publishing lock:", error);
    return false;
  }

  return data === true;
}

async function markLock(
  supabase: SupabaseClient,
  userId: string,
  contentId: string,
  state: "sending" | "published" | "uncertain",
  postId?: string,
): Promise<boolean> {
  const functionName =
    state === "sending"
      ? "mark_facebook_publish_sending"
      : "finish_facebook_publish_lock";

  const args =
    state === "sending"
      ? {
          p_user_id: userId,
          p_content_id: contentId,
        }
      : {
          p_user_id: userId,
          p_content_id: contentId,
          p_state: state,
          p_post_id: postId ?? null,
        };

  const { data, error } = await supabase.rpc(functionName, args);

  if (error) {
    console.error(`Could not mark publishing lock as ${state}:`, error);
    return false;
  }

  return data === true;
}

export async function publishFacebookContent({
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
  const systemToken = process.env.META_SYSTEM_USER_ACCESS_TOKEN;

  if (!systemToken) {
    throw new FacebookPublishError(
      "Facebook publishing is not configured on the server.",
    );
  }

  const { data: account, error: accountError } = await supabase
    .from("social_accounts")
    .select("id, platform, platform_account_id, is_connected")
    .eq("id", socialAccountId)
    .eq("user_id", userId)
    .eq("platform", "facebook")
    .eq("is_connected", true)
    .maybeSingle();

  if (accountError || !account || !account.platform_account_id) {
    throw new FacebookPublishError("The selected Facebook Page is not connected.");
  }

  const pageId = account.platform_account_id;

  // Confirm ownership and eligibility before reserving the content.
  const { data: content, error: contentError } = await supabase
    .from("content")
    .select("id, title, caption, media_type, media_path, status")
    .eq("id", contentId)
    .eq("user_id", userId)
    .eq("social_account_id", socialAccountId)
    .single();

  if (contentError || !content) {
    throw new FacebookPublishError(
      "Could not find this content in the user's library.",
    );
  }

  if (content.status !== "draft") {
    throw new FacebookPublishError(
      "Only draft content can be published.",
    );
  }

  if (
    !["image", "video"].includes(content.media_type) ||
    !content.media_path
  ) {
    throw new FacebookPublishError(
      "This content must have a valid image or video file.",
    );
  }

  const mediaType = content.media_type as "image" | "video";

  const rawCaption =
    typeof caption === "string" && caption.trim()
      ? caption.trim()
      : content.caption?.trim() || "";

  const finalCaption = removeLinks(rawCaption);

  if (!finalCaption) {
    throw new FacebookPublishError(
      "A caption is required before publishing.",
    );
  }

  const extension =
    content.media_path.split(".").pop()?.toLowerCase() || "";

  const mimeType =
    mediaType === "image"
      ? IMAGE_TYPES[extension]
      : VIDEO_TYPES[extension];

  if (!mimeType) {
    throw new FacebookPublishError(
      `Unsupported ${mediaType} format: ${extension}`,
    );
  }

  // Atomically reserve this content.
  const { data: acquired, error: acquireError } = await supabase.rpc(
    "acquire_facebook_publish_lock",
    {
      p_user_id: userId,
      p_content_id: contentId,
    },
  );

  if (acquireError) {
    throw new FacebookPublishError(
      `Could not reserve this content for publishing: ${acquireError.message}`,
    );
  }

  if (acquired !== true) {
    throw new FacebookPublishError(
      "This content is already reserved, publishing, published, or awaiting reconciliation.",
    );
  }

  let sendingStarted = false;
  let lockFinalized = false;

  try {
    // Retrieve the Facebook Page access token.
    let accountsResponse: Response;

    try {
      accountsResponse = await fetch(
        `${GRAPH_API}/me/accounts?fields=id,name,tasks,access_token&limit=100`,
        {
          headers: {
            Authorization: `Bearer ${systemToken}`,
          },
          cache: "no-store",
          signal: AbortSignal.timeout(20000),
        },
      );
    } catch {
      throw new FacebookPublishError(
        "Could not verify the Facebook Page connection. No post was attempted.",
        { retryable: true },
      );
    }

    if (!accountsResponse.ok) {
      const errorText = await accountsResponse.text();

      throw new FacebookPublishError(
        `Facebook Page verification failed: ${errorText.slice(0, 500)}`,
        { retryable: accountsResponse.status >= 500 },
      );
    }

    let accountsResult: {
      data?: Array<{
        id: string;
        access_token?: string;
      }>;
      error?: { message?: string };
    };

    try {
      accountsResult = await accountsResponse.json();
    } catch {
      throw new FacebookPublishError(
        "Facebook returned an unreadable Page verification response.",
      );
    }

    if (accountsResult.error) {
      throw new FacebookPublishError(
        accountsResult.error.message ||
          "Facebook could not verify the connected Page.",
      );
    }

    const page = accountsResult.data?.find(
      (account) => account.id === pageId,
    );

    if (!page?.access_token) {
      throw new FacebookPublishError(
        "The connected Facebook Page access token could not be retrieved.",
      );
    }

    // Download the media from Supabase Storage.
    const { data: media, error: mediaError } = await supabase.storage
      .from(BUCKET)
      .download(content.media_path);

    if (mediaError || !media) {
      throw new FacebookPublishError(
        `Could not download media from Supabase Storage: ${
          mediaError?.message || "Unknown error"
        }`,
        { retryable: true },
      );
    }

    if (mediaType === "image" && media.size > 10 * 1024 * 1024) {
      throw new FacebookPublishError("Images must not exceed 10MB.");
    }

    if (mediaType === "video" && media.size > 50 * 1024 * 1024) {
      throw new FacebookPublishError("Videos must not exceed 50MB.");
    }

    const formData = new FormData();

    formData.append(
      "source",
      new Blob([await media.arrayBuffer()], { type: mimeType }),
      `bgameworld.${extension}`,
    );

    if (mediaType === "image") {
      formData.append("caption", finalCaption);
      formData.append("published", "true");
    } else {
      formData.append("description", finalCaption);
      formData.append("published", "true");
    }

    const endpoint =
      mediaType === "image"
        ? `${GRAPH_API}/${pageId}/photos`
        : `${GRAPH_API}/${pageId}/videos`;

    // Move the lock to sending immediately before the Facebook request.
    const sendingMarked = await markLock(
      supabase,
      userId,
      contentId,
      "sending",
    );

    if (!sendingMarked) {
      throw new FacebookPublishError(
        "Could not confirm the publishing reservation. No Facebook post was attempted.",
      );
    }

    sendingStarted = true;

    let publishResponse: Response;

    try {
      publishResponse = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${page.access_token}`,
        },
        body: formData,
        cache: "no-store",
        signal: AbortSignal.timeout(55000),
      });
    } catch (error) {
      throw new FacebookPublishError(
        error instanceof Error && error.name === "TimeoutError"
          ? "Facebook publishing timed out. Check the Page before retrying."
          : "The connection failed during publishing. Check the Page before retrying.",
        { uncertain: true },
      );
    }

    let publishResult: {
      id?: string;
      post_id?: string;
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
      };
    };

    try {
      publishResult = await publishResponse.json();
    } catch {
      throw new FacebookPublishError(
        "Facebook returned an unreadable publishing response. Check the Page before retrying.",
        { uncertain: true },
      );
    }

    if (!publishResponse.ok || publishResult.error) {
      const message =
        publishResult.error?.message ||
        `Facebook rejected the post (HTTP ${publishResponse.status}).`;

      // A server error can occur after Facebook accepted the post.
      if (publishResponse.status >= 500) {
        throw new FacebookPublishError(
          `${message} The result is uncertain. Check the Page before retrying.`,
          { uncertain: true },
        );
      }

      // A clear 4xx rejection is treated as a confirmed failure.
      const released = await releaseLock(
        supabase,
        userId,
        contentId,
      );

      lockFinalized = released;

      if (!released) {
        await markLock(
          supabase,
          userId,
          contentId,
          "uncertain",
        );
        lockFinalized = true;
      }

      throw new FacebookPublishError(message);
    }

    const postId = publishResult.post_id || publishResult.id;

    if (!postId) {
      throw new FacebookPublishError(
        "Facebook may have accepted the post but returned no post ID. Check the Page before retrying.",
        { uncertain: true },
      );
    }

    // Facebook accepted the post. Update our content record.
    const { data: updatedContent, error: updateError } = await supabase
      .from("content")
      .update({
        status: "published",
        caption: finalCaption,
      })
      .eq("id", contentId)
      .eq("user_id", userId)
      .select("id")
      .maybeSingle();

    if (updateError || !updatedContent) {
      console.error(
        "Facebook accepted the post, but the content update could not be confirmed:",
        updateError ?? "The content row was not updated.",
      );

      throw new FacebookPublishError(
        `Facebook published the post (${postId}), but the content status could not be updated. Do not retry. Reconcile this post manually.`,
        { uncertain: true },
      );
    }

    // Record the successful post in the lock table.
    const finished = await markLock(
      supabase,
      userId,
      contentId,
      "published",
      postId,
    );

    if (!finished) {
      throw new FacebookPublishError(
        `Facebook published the post (${postId}), but the publishing lock could not be finalized. Do not retry. Reconcile this post manually.`,
        { uncertain: true },
      );
    }

    lockFinalized = true;

    return {
      postId,
      mediaType,
    };
  } catch (error) {
    if (!lockFinalized) {
      if (sendingStarted) {
        // Once the request may have reached Facebook, fail closed.
        const uncertainMarked = await markLock(
          supabase,
          userId,
          contentId,
          "uncertain",
        );

        lockFinalized = uncertainMarked;
      } else {
        // Before sending, failures are safe to release.
        const released = await releaseLock(
          supabase,
          userId,
          contentId,
        );

        lockFinalized = released;
      }
    }

    if (error instanceof FacebookPublishError) {
      throw error;
    }

    throw new FacebookPublishError(
      error instanceof Error
        ? error.message
        : "An unexpected Facebook publishing error occurred.",
      { uncertain: sendingStarted },
    );
  }
}