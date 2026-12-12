import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

const MR_BEAN_FACEBOOK_PAGE_ID = "1486405157887685";
const INSTAGRAM_ACCOUNT_ID = "17841477569632370";
const YOUTUBE_CHANNEL_ID = "UCzSMsFTnOKslgr8miLsLpsw";
const LOOKBACK_HOURS = 24;

type FacebookQueueRow = {
  user_id: string;
  content_id: string;
  social_account_id: string;
  caption: string | null;
  scheduled_at: string;
  status: string;
};

type SyncSummary = {
  facebookQueueRowsChecked: number;
  draftDeliveriesCreated: number;
  alreadyExisted: number;
  skipped: number;
  errors: string[];
};

/**
 * Mirrors the existing Mr. Bean Facebook schedule into approval-only
 * Instagram and BGameWorld YouTube delivery drafts.
 *
 * Important:
 * - Reads the existing Facebook queue; never updates or claims it.
 * - Only targets the explicitly configured Mr. Bean Instagram and BGameWorld.
 * - Creates status='draft' records, so this function cannot publish anything.
 * - Uses the original content.id and scheduled time; no media is copied.
 */
export async function syncLegacyMrBeanDeliveries({
  supabase,
  userId,
}: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<SyncSummary> {
  const summary: SyncSummary = {
    facebookQueueRowsChecked: 0,
    draftDeliveriesCreated: 0,
    alreadyExisted: 0,
    skipped: 0,
    errors: [],
  };

  const { data: facebookAccount, error: facebookAccountError } = await supabase
    .from("social_accounts")
    .select("id")
    .eq("user_id", userId)
    .eq("platform", "facebook")
    .eq("platform_account_id", MR_BEAN_FACEBOOK_PAGE_ID)
    .eq("is_connected", true)
    .maybeSingle();

  if (facebookAccountError || !facebookAccount) {
    throw new Error("The connected Mr. Bean Facebook Page could not be verified.");
  }

  const { data: destinations, error: destinationsError } = await supabase
    .from("social_accounts")
    .select("id, platform, platform_account_id, is_connected")
    .eq("user_id", userId)
    .eq("is_connected", true)
    .in("platform_account_id", [INSTAGRAM_ACCOUNT_ID, YOUTUBE_CHANNEL_ID]);

  if (destinationsError) {
    throw new Error("Could not verify the selected Instagram and YouTube accounts.");
  }

  const instagram = destinations?.find(
    (account) =>
      account.platform === "instagram" &&
      account.platform_account_id === INSTAGRAM_ACCOUNT_ID,
  );
  const youtube = destinations?.find(
    (account) =>
      account.platform === "youtube" &&
      account.platform_account_id === YOUTUBE_CHANNEL_ID,
  );

  if (!instagram || !youtube) {
    throw new Error(
      "Both @mr.beanfanpage01 and BGameWorld must be connected before mirroring the Facebook schedule.",
    );
  }

  const lookback = new Date(
    Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000,
  ).toISOString();

  const { data: queueRows, error: queueError } = await supabase
    .from("publishing_queue")
    .select("user_id, content_id, social_account_id, caption, scheduled_at, status")
    .eq("user_id", userId)
    .eq("social_account_id", facebookAccount.id)
    .in("status", ["scheduled", "processing", "published"])
    .gte("scheduled_at", lookback)
    .order("scheduled_at", { ascending: true })
    .limit(500);

  if (queueError) {
    throw new Error("Could not read the existing Mr. Bean Facebook schedule.");
  }

  const facebookRows = (queueRows ?? []) as FacebookQueueRow[];
  summary.facebookQueueRowsChecked = facebookRows.length;

  for (const queueRow of facebookRows) {
    const { data: content, error: contentError } = await supabase
      .from("content")
      .select("id, media_type, media_path, title, description")
      .eq("id", queueRow.content_id)
      .eq("user_id", userId)
      .maybeSingle();

    if (contentError || !content?.media_path) {
      summary.skipped += 1;
      if (contentError) {
        summary.errors.push(
          `Could not verify content ${queueRow.content_id}: ${contentError.message}`,
        );
      }
      continue;
    }

    if (!["image", "video"].includes(content.media_type)) {
      summary.skipped += 1;
      continue;
    }

    const targets = [
      {
        social_account_id: instagram.id,
        caption: queueRow.caption,
        title: null,
        description: null,
      },
      {
        social_account_id: youtube.id,
        caption: null,
        title: content.title ?? "BGameWorld video",
        description: queueRow.caption ?? content.description ?? "",
      },
    ];

    for (const target of targets) {
      const { data: inserted, error: insertError } = await supabase
        .from("content_platform_deliveries")
        .upsert(
          {
            user_id: userId,
            content_id: queueRow.content_id,
            social_account_id: target.social_account_id,
            caption: target.caption,
            title: target.title,
            description: target.description,
            scheduled_at: queueRow.scheduled_at,
            status: "draft",
            updated_at: new Date().toISOString(),
          },
          {
            onConflict: "content_id,social_account_id",
            ignoreDuplicates: true,
          },
        )
        .select("id");

      if (insertError) {
        summary.errors.push(
          `Could not create approval draft for content ${queueRow.content_id}: ${insertError.message}`,
        );
        continue;
      }

      if (inserted && inserted.length > 0) {
        summary.draftDeliveriesCreated += 1;
      } else {
        summary.alreadyExisted += 1;
      }
    }
  }

  return summary;
}
