import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { publishFolderFacebookDelivery } from "@/lib/facebook/publish-folder-delivery";
import { publishInstagramContent } from "@/lib/instagram/publish-content";
import { publishYouTubeContent } from "@/lib/youtube/publish-content";

type ClaimedDelivery = {
  id: string;
  user_id: string;
  content_id: string;
  category_id: string;
  social_account_id: string;
  caption: string | null;
  attempts: number;
  claim_token: string;
};

type DeliveryAccount = {
  platform: "facebook" | "instagram" | "youtube";
  is_connected: boolean;
};

export type FolderDeliveryPublishSummary = {
  claimed: number;
  published: number;
  failed: number;
  uncertain: number;
  skipped: number;
  errors: string[];
};

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : "Unknown publishing error").slice(0, 1000);
}

function isUncertain(error: unknown): boolean {
  return typeof error === "object" && error !== null && "uncertain" in error
    && (error as { uncertain?: unknown }).uncertain === true;
}

/**
 * Claims due deliveries atomically and publishes them through the existing
 * platform adapters. This worker never mutates legacy content or Facebook queues.
 */
export async function publishFolderAccountDeliveries({
  supabase,
  batchSize = 3,
}: {
  supabase: SupabaseClient;
  batchSize?: number;
}): Promise<FolderDeliveryPublishSummary> {
  const summary: FolderDeliveryPublishSummary = {
    claimed: 0, published: 0, failed: 0, uncertain: 0, skipped: 0, errors: [],
  };

  const { data: recovered, error: recoveryError } = await supabase.rpc(
    "recover_expired_content_platform_deliveries",
  );
  if (recoveryError) {
    summary.errors.push(`Expired-delivery recovery failed: ${recoveryError.message}`);
  } else if (typeof recovered === "number" && recovered > 0) {
    summary.errors.push(`Marked ${recovered} expired delivery/deliveries uncertain; manual reconciliation is required before retry.`);
  }

  // If the scheduler was down, posts more than an hour late are cancelled (and
  // their items reused in later slots) rather than all going out at once.
  const { data: missed, error: missedError } = await supabase.rpc(
    "cancel_missed_content_platform_deliveries",
    { p_max_late_minutes: 60 },
  );
  if (missedError) {
    summary.errors.push(`Missed-delivery cleanup failed: ${missedError.message}`);
  } else if (typeof missed === "number" && missed > 0) {
    summary.skipped += missed;
  }

  const { data, error } = await supabase.rpc(
    "claim_due_content_platform_deliveries",
    { p_batch_size: Math.min(Math.max(batchSize, 1), 5), p_lease_seconds: 900 },
  );
  if (error) throw new Error(`Could not claim due Auto-Pilot deliveries: ${error.message}`);

  const deliveries = (data ?? []) as ClaimedDelivery[];
  summary.claimed = deliveries.length;

  for (const delivery of deliveries) {
    // Once a provider confirms publication, any later database failure must be
    // treated as uncertain, never as a retryable publishing failure.
    let platformAccepted = false;
    try {
      const [{ data: account, error: accountError }, { data: content, error: contentError }] = await Promise.all([
        supabase.from("social_accounts")
          .select("platform,is_connected")
          .eq("id", delivery.social_account_id)
          .eq("user_id", delivery.user_id)
          .maybeSingle(),
        supabase.from("content")
          .select("title,description,media_type")
          .eq("id", delivery.content_id)
          .eq("user_id", delivery.user_id)
          .maybeSingle(),
      ]);
      if (accountError) throw accountError;
      if (contentError) throw contentError;
      if (!account?.is_connected || !content) {
        throw new Error("The destination account is disconnected or the original content is unavailable.");
      }

      let platformPostId: string;
      const caption = delivery.caption?.trim() || "";
      if (!caption) throw new Error("This delivery has no generated caption; it was not published.");

      if (account.platform === "facebook") {
        const result = await publishFolderFacebookDelivery({
          supabase, userId: delivery.user_id, contentId: delivery.content_id,
          socialAccountId: delivery.social_account_id, caption,
        });
        platformPostId = result.postId;
      } else if (account.platform === "instagram") {
        const result = await publishInstagramContent({
          supabase, userId: delivery.user_id, contentId: delivery.content_id,
          socialAccountId: delivery.social_account_id, caption,
        });
        platformPostId = result.postId;
      } else if (account.platform === "youtube") {
        if (content.media_type !== "video") throw new Error("YouTube only accepts video content.");
        const result = await publishYouTubeContent({
          supabase, userId: delivery.user_id, contentId: delivery.content_id,
          socialAccountId: delivery.social_account_id,
          title: content.title || "BGameWorld video",
          description: caption || content.description || "",
          privacyStatus: "public",
        });
        platformPostId = result.videoId;
      } else {
        throw new Error("Unsupported destination platform.");
      }

      platformAccepted = true;
      const { data: updated, error: updateError } = await supabase
        .from("content_platform_deliveries")
        .update({
          status: "published",
          platform_post_id: platformPostId,
          published_at: new Date().toISOString(),
          claim_token: null,
          claim_expires_at: null,
          last_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", delivery.id)
        .eq("status", "processing")
        .eq("claim_token", delivery.claim_token)
        .select("id")
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) {
        summary.uncertain++;
        summary.errors.push(`Delivery ${delivery.id}: platform accepted the post, but its claim was lost before recording success. Reconcile manually.`);
        continue;
      }

      const { error: historyError } = await supabase.from("content_platform_delivery_history").insert({
        delivery_id: delivery.id,
        user_id: delivery.user_id,
        event: "published",
        attempt_number: delivery.attempts,
        details: { platform_post_id: platformPostId },
      });
      if (historyError) summary.errors.push(`Delivery ${delivery.id}: published, but history logging failed: ${historyError.message}`);
      summary.published++;
    } catch (error) {
      const message = errorMessage(error);
      const uncertain = platformAccepted || isUncertain(error);
      const nextStatus = uncertain ? "uncertain" : "failed";
      const { data: updated, error: updateError } = await supabase
        .from("content_platform_deliveries")
        .update({
          status: nextStatus,
          claim_token: null,
          claim_expires_at: null,
          last_error: message,
          updated_at: new Date().toISOString(),
        })
        .eq("id", delivery.id)
        .eq("status", "processing")
        .eq("claim_token", delivery.claim_token)
        .select("id")
        .maybeSingle();

      if (updateError || !updated) {
        summary.errors.push(`Delivery ${delivery.id}: ${message}; could not safely record outcome${updateError ? `: ${updateError.message}` : ""}.`);
        summary.uncertain++;
        continue;
      }

      const { error: historyError } = await supabase.from("content_platform_delivery_history").insert({
        delivery_id: delivery.id,
        user_id: delivery.user_id,
        event: uncertain ? "marked_uncertain" : "failed",
        attempt_number: delivery.attempts,
        details: { error: message },
      });
      if (historyError) summary.errors.push(`Delivery ${delivery.id}: history logging failed: ${historyError.message}`);
      if (uncertain) summary.uncertain++;
      else summary.failed++;
      summary.errors.push(`Delivery ${delivery.id}: ${message}`);
    }
  }

  return summary;
}
