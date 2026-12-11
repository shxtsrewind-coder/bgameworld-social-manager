
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  FacebookPublishError,
  publishFacebookContent,
} from "@/lib/facebook/publish-content";

const MAX_ATTEMPTS = 4;

const RETRY_DELAYS_MINUTES = [5, 15, 60];

const DEFAULT_BATCH_SIZE = 5;

type QueueItem = {
  id: string;
  user_id: string;
  content_id: string;
  social_account_id: string;
  caption: string | null;
  scheduled_at: string;
  attempts: number;
};

type WorkerSummary = {
  checked: number;
  claimed: number;
  published: number;
  retried: number;
  failed: number;
  skipped: number;
  errors: string[];
};

function getErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Unknown publishing error.";
}

async function recordHistory(
  supabase: SupabaseClient,
  item: QueueItem,
  status: "published" | "failed",
  details: {
    postId?: string;
    errorMessage?: string;
  } = {},
) {
  const { error } = await supabase
    .from("publishing_history")
    .insert({
      user_id: item.user_id,
      queue_id: item.id,
      content_id: item.content_id,
      social_account_id: item.social_account_id,
      platform: "facebook",
      status,
      platform_post_id: details.postId ?? null,
      error_message: details.errorMessage ?? null,
      published_at:
        status === "published" ? new Date().toISOString() : null,
    });

  if (error) {
    console.error("Could not record publishing history:", error);
  }
}

async function releaseClaim(
  supabase: SupabaseClient,
  item: QueueItem,
): Promise<boolean> {
  // Restore the attempt count because no Facebook publication was attempted.
  const { data, error } = await supabase
    .from("publishing_queue")
    .update({
      status: "scheduled",
      attempts: Math.max(0, item.attempts - 1),
      updated_at: new Date().toISOString(),
    })
    .eq("id", item.id)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error(
      `Could not release queue item ${item.id}:`,
      error,
    );
    return false;
  }

  if (!data) {
    console.error(
      `Queue item ${item.id} could not be released because it is no longer processing.`,
    );
    return false;
  }

  return true;
}

async function markFailed(
  supabase: SupabaseClient,
  item: QueueItem,
  message: string,
) {
  const { data, error } = await supabase
    .from("publishing_queue")
    .update({
      status: "failed",
      last_error: message.slice(0, 2000),
      updated_at: new Date().toISOString(),
    })
    .eq("id", item.id)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Could not mark queue item as failed:", error);
    return false;
  }

  if (!data) {
    console.error(
      `Queue item ${item.id} could not be marked failed because it is no longer processing.`,
    );
    return false;
  }

  // Publishing history is readable by the owning user. Keep provider and
  // database diagnostics in server logs / internal queue state only.
  await recordHistory(supabase, item, "failed", {
    errorMessage:
      "Facebook could not publish this post. Check the Page connection and content, then try again if the post is not already visible.",
  });

  return true;
}

async function handlePublishingFailure(
  supabase: SupabaseClient,
  item: QueueItem,
  error: unknown,
): Promise<"retried" | "failed"> {
  const message = getErrorMessage(error);

  // Unknown errors are not automatically retried because we cannot
  // safely determine whether Facebook accepted the publication.
  const publishError =
    error instanceof FacebookPublishError ? error : null;

  const retryable =
    publishError?.retryable === true &&
    publishError.uncertain === false;

  if (!retryable || item.attempts >= MAX_ATTEMPTS) {
    await markFailed(supabase, item, message);
    return "failed";
  }

  const delayMinutes =
    RETRY_DELAYS_MINUTES[item.attempts - 1] ?? 60;

  const nextScheduledAt = new Date(
    Date.now() + delayMinutes * 60 * 1000,
  ).toISOString();

  const { data: rescheduledItem, error: updateError } = await supabase
    .from("publishing_queue")
    .update({
      status: "scheduled",
      scheduled_at: nextScheduledAt,
      last_error: message.slice(0, 2000),
      updated_at: new Date().toISOString(),
    })
    .eq("id", item.id)
    .eq("status", "processing")
    .select("id")
    .maybeSingle();

  if (updateError || !rescheduledItem) {
    console.error(
      "Could not confirm rescheduling of failed publication:",
      updateError ?? "Queue item is no longer processing.",
    );

    // Leave the item in processing for manual reconciliation.
    return "failed";
  }

  return "retried";
}

export async function processPublishingQueue({
  supabase,
  batchSize = DEFAULT_BATCH_SIZE,
}: {
  supabase: SupabaseClient;
  batchSize?: number;
}): Promise<WorkerSummary> {
  const summary: WorkerSummary = {
    checked: 0,
    claimed: 0,
    published: 0,
    retried: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  };

  // Recover only stale claims that are proven not to have entered an
  // active or completed Facebook publication state.
  const { data: recoveredClaims, error: recoveryError } = await supabase.rpc(
    "recover_stale_publishing_queue_claims",
  );

  if (recoveryError) {
    throw new Error(
      "Could not recover stale publishing queue claims: " + recoveryError.message,
    );
  }

  if (typeof recoveredClaims === "number" && recoveredClaims > 0) {
    console.info("Recovered safe stale publishing queue claims:", recoveredClaims);
  }

  const now = new Date().toISOString();

  const { data: dueItems, error: fetchError } = await supabase
    .from("publishing_queue")
    .select(
      "id, user_id, content_id, social_account_id, caption, scheduled_at, attempts",
    )
    .eq("status", "scheduled")
    .lte("scheduled_at", now)
    .order("scheduled_at", { ascending: true })
    .limit(Math.max(1, Math.min(batchSize, 20)));

  if (fetchError) {
    throw new Error(
      `Could not load scheduled publications: ${fetchError.message}`,
    );
  }

  const items = (dueItems ?? []) as QueueItem[];

  summary.checked = items.length;

  for (const candidate of items) {
    // First safety check: Auto-Pilot must be enabled before claiming.
    const { data: autoPilotSettings, error: settingsError } =
      await supabase
        .from("auto_pilot_settings")
        .select("enabled")
        .eq("user_id", candidate.user_id)
        .eq("social_account_id", candidate.social_account_id)
        .maybeSingle();

    if (settingsError) {
      summary.errors.push(
        `Could not verify Auto-Pilot settings for user ${candidate.user_id}: ${settingsError.message}`,
      );
      summary.skipped += 1;
      continue;
    }

    if (!autoPilotSettings || autoPilotSettings.enabled !== true) {
      summary.skipped += 1;
      continue;
    }

    // Atomically claim the row. Only a worker that successfully changes
    // scheduled -> processing is allowed to publish it.
    const nextAttempt = candidate.attempts + 1;

    const { data: claimedItem, error: claimError } = await supabase
      .from("publishing_queue")
      .update({
        status: "processing",
        attempts: nextAttempt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", candidate.id)
      .eq("status", "scheduled")
      .lte("scheduled_at", new Date().toISOString())
      .select(
        "id, user_id, content_id, social_account_id, caption, scheduled_at, attempts",
      )
      .maybeSingle();

    if (claimError) {
      summary.errors.push(
        `Could not claim queue item ${candidate.id}: ${claimError.message}`,
      );
      continue;
    }

    if (!claimedItem) {
      summary.skipped += 1;
      continue;
    }

    const item = claimedItem as QueueItem;

    summary.claimed += 1;

    try {
      // Confirm the destination account still exists and is connected.
      const { data: account, error: accountError } = await supabase
        .from("social_accounts")
        .select("id, platform, platform_account_id, is_connected")
        .eq("id", item.social_account_id)
        .eq("user_id", item.user_id)
        .eq("social_account_id", item.social_account_id)
        .maybeSingle();

      if (accountError) {
        throw new Error(
          `Could not verify the Facebook account: ${accountError.message}`,
        );
      }

      if (
        !account ||
        account.platform !== "facebook" ||
        account.is_connected !== true
      ) {
        throw new Error(
          "The scheduled Facebook Page is missing, disconnected, or does not match the configured Page.",
        );
      }

      // Second safety check: verify Auto-Pilot is STILL enabled
      // immediately before sending anything to Facebook.
      const {
        data: latestSettings,
        error: latestSettingsError,
      } = await supabase
        .from("auto_pilot_settings")
        .select("enabled")
        .eq("user_id", item.user_id)
        .maybeSingle();

      if (latestSettingsError) {
        summary.errors.push(
          `Could not recheck Auto-Pilot for queue item ${item.id}: ${latestSettingsError.message}`,
        );

        const released = await releaseClaim(supabase, item);

        if (!released) {
          summary.errors.push(
            `Queue item ${item.id} needs manual reconciliation.`,
          );
        }

        summary.skipped += 1;
        continue;
      }

      if (!latestSettings || latestSettings.enabled !== true) {
        const released = await releaseClaim(supabase, item);

        if (!released) {
          summary.errors.push(
            `Auto-Pilot is OFF, but queue item ${item.id} could not be returned to scheduled.`,
          );
        }

        summary.skipped += 1;
        continue;
      }

      // Publish only after both safety checks pass.
      const result = await publishFacebookContent({
        supabase,
        userId: item.user_id,
        contentId: item.content_id,
        socialAccountId: item.social_account_id,
        caption: item.caption ?? undefined,
      });

      // Facebook has accepted the post. Never retry if queue bookkeeping fails.
      const { data: publishedQueueItem, error: queueUpdateError } = await supabase
        .from("publishing_queue")
        .update({
          status: "published",
          published_at: new Date().toISOString(),
          platform_post_id: result.postId,
          last_error: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", item.id)
        .eq("status", "processing")
        .select("id")
        .maybeSingle();

      if (queueUpdateError || !publishedQueueItem) {
        console.error(
          `Facebook accepted ${result.postId}, but the queue update could not be confirmed:`,
          queueUpdateError ?? "Queue item is no longer processing.",
        );

        await recordHistory(supabase, item, "published", {
          postId: result.postId,
        });

        summary.errors.push(
          `Post ${result.postId} was accepted by Facebook, but queue item ${item.id} needs manual reconciliation.`,
        );

        continue;
      }

      await recordHistory(supabase, item, "published", {
        postId: result.postId,
      });

      summary.published += 1;
    } catch (error) {
      const message = getErrorMessage(error);

      summary.errors.push(`Queue item ${item.id}: ${message}`);

      const outcome = await handlePublishingFailure(
        supabase,
        item,
        error,
      );

      if (outcome === "retried") {
        summary.retried += 1;
      } else {
        summary.failed += 1;
      }
    }
  }

  return summary;
}