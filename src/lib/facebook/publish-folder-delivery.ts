import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

const GRAPH_API = "https://graph.facebook.com/v27.0";
const BUCKET = "bgameworld-media";

export class FolderFacebookPublishError extends Error {
  readonly uncertain: boolean;
  constructor(message: string, uncertain = false) {
    super(message);
    this.name = "FolderFacebookPublishError";
    this.uncertain = uncertain;
  }
}

function cleanCaption(value: string) {
  return value
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/www\.\S+/gi, "")
    .trim();
}

/** Publishes for a folder/account delivery without touching legacy Facebook locks or content status. */
export async function publishFolderFacebookDelivery({
  supabase, userId, contentId, socialAccountId, caption,
}: {
  supabase: SupabaseClient;
  userId: string;
  contentId: string;
  socialAccountId: string;
  caption: string;
}): Promise<{ postId: string }> {
  const systemToken = process.env.META_SYSTEM_USER_ACCESS_TOKEN;
  if (!systemToken) throw new FolderFacebookPublishError("Facebook publishing is not configured.");

  const [{ data: account }, { data: content }] = await Promise.all([
    supabase.from("social_accounts")
      .select("platform_account_id,is_connected")
      .eq("id", socialAccountId).eq("user_id", userId)
      .eq("platform", "facebook").maybeSingle(),
    supabase.from("content")
      .select("media_type,media_path")
      .eq("id", contentId).eq("user_id", userId).maybeSingle(),
  ]);
  if (!account?.is_connected || !account.platform_account_id) {
    throw new FolderFacebookPublishError("The selected Facebook Page is not connected.");
  }
  if (!content?.media_path || !["image", "video"].includes(content.media_type)) {
    throw new FolderFacebookPublishError("The original item has no supported media file.");
  }

  let pagesResponse: Response;
  try {
    pagesResponse = await fetch(
      `${GRAPH_API}/me/accounts?fields=id,access_token&limit=100`,
      { headers: { Authorization: `Bearer ${systemToken}` }, cache: "no-store", signal: AbortSignal.timeout(20000) },
    );
  } catch {
    throw new FolderFacebookPublishError("Could not verify Facebook Page credentials; no post was attempted.");
  }
  if (!pagesResponse.ok) throw new FolderFacebookPublishError("Facebook Page credential lookup failed.");
  const pages = await pagesResponse.json() as { data?: Array<{id:string;access_token?:string}> };
  const page = pages.data?.find((item) => item.id === account.platform_account_id);
  if (!page?.access_token) throw new FolderFacebookPublishError("Could not retrieve the selected Page access token.");

  const { data: media, error } = await supabase.storage.from(BUCKET).download(content.media_path);
  if (error || !media) throw new FolderFacebookPublishError("Could not retrieve media from storage.");
  const isImage = content.media_type === "image";
  if ((isImage && media.size > 10 * 1024 * 1024) || (!isImage && media.size > 50 * 1024 * 1024)) {
    throw new FolderFacebookPublishError("Media exceeds the Facebook publisher's current size limit.");
  }
  const extension = content.media_path.split(".").pop()?.toLowerCase() || "";
  const mime = isImage
    ? ({jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",gif:"image/gif"} as Record<string,string>)[extension]
    : ({mp4:"video/mp4",mov:"video/quicktime",m4v:"video/x-m4v"} as Record<string,string>)[extension];
  if (!mime) throw new FolderFacebookPublishError("Unsupported Facebook media format.");

  const form = new FormData();
  form.append("source", new Blob([await media.arrayBuffer()], {type:mime}), `bgameworld.${extension}`);
  form.append(isImage ? "caption" : "description", cleanCaption(caption));
  form.append("published", "true");

  let response: Response;
  try {
    response = await fetch(
      `${GRAPH_API}/${account.platform_account_id}/${isImage ? "photos" : "videos"}`,
      { method:"POST", headers:{Authorization:`Bearer ${page.access_token}`}, body:form, cache:"no-store", signal:AbortSignal.timeout(55000) },
    );
  } catch {
    throw new FolderFacebookPublishError("Facebook connection ended during publishing; reconcile before retrying.", true);
  }
  const result = await response.json().catch(() => ({})) as {id?:string;post_id?:string;error?:{message?:string}};
  if (!response.ok || result.error) {
    throw new FolderFacebookPublishError(
      result.error?.message || `Facebook returned HTTP ${response.status}.`,
      response.status >= 500,
    );
  }
  const postId = result.post_id || result.id;
  if (!postId) throw new FolderFacebookPublishError("Facebook may have accepted the post but returned no ID.", true);
  return {postId};
}
