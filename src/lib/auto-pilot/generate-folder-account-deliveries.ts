import "server-only";

import { randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { generateCaption } from "@/lib/ai/generate-caption";
import { selectNextMedia } from "./rotation-selection.mjs";
import { getDailySlots, localDateKey, nextDateKey, openSlots, zonedInstant } from "./posting-slot.mjs";

type Setting = {
  id: string;
  user_id: string;
  category_id: string;
  social_account_id: string;
  daily_posts: number;
  posting_time: string;
  window_end_time: string;
  timezone: string;
  exhausted_at: string | null;
};

type Media = {
  id: string;
  media_type: "image" | "video";
  created_at: string;
};

type Delivery = {
  id: string;
  content_id: string;
  status: string;
  rotation_number: number;
  attempts: number;
  caption: string | null;
  scheduled_at: string;
};

// Deliveries in these states use up one of the day's posts.
const COUNTED_STATUSES = ["scheduled", "processing", "published", "uncertain"];
// A run this many minutes late for a slot still fills it; later runs skip it.
const GRACE_MINUTES = 30;
// Deliveries (and their AI captions) are created this far ahead of their slot.
const HORIZON_MINUTES = 60;
const PAGE_SIZE = 1000;

/** Reads every row of a query, page by page, past the API's row limit. */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

function localDayBounds(dateKey: string, timezone: string) {
  return {
    start: zonedInstant(dateKey, "00:00", timezone).toISOString(),
    end: zonedInstant(nextDateKey(dateKey), "00:00", timezone).toISOString(),
  };
}

export type FolderAutopilotSummary = {
  settingsProcessed: number;
  deliveriesCreated: number;
  deliveriesRequeued: number;
  foldersUsedUp: number;
  skipped: number;
  errors: string[];
};

/**
 * Plans upcoming posts for every enabled folder/account pair.
 *
 * Each pair posts `daily_posts` times a day, spread evenly from posting_time to
 * window_end_time in its timezone. A delivery is created up to an hour before
 * its slot. Each item in the folder is posted once per account; when none are
 * left the pair is flagged as used up and resumes when new media is added.
 */
export async function generateFolderAccountDeliveries({
  supabase,
  now = new Date(),
}: {
  supabase: SupabaseClient;
  now?: Date;
}): Promise<FolderAutopilotSummary> {
  const summary: FolderAutopilotSummary = {
    settingsProcessed: 0, deliveriesCreated: 0, deliveriesRequeued: 0,
    foldersUsedUp: 0, skipped: 0, errors: [],
  };

  const { data: settings, error } = await supabase
    .from("folder_account_autopilot_settings")
    .select("id,user_id,category_id,social_account_id,daily_posts,posting_time,window_end_time,timezone,exhausted_at")
    .eq("enabled", true);
  if (error) throw new Error(`Could not load folder Auto-Pilot settings: ${error.message}`);

  for (const setting of (settings ?? []) as Setting[]) {
    summary.settingsProcessed++;
    const lockToken = randomUUID();
    const { data: acquired, error: lockError } = await supabase.rpc(
      "acquire_folder_autopilot_scheduler_lock",
      { p_setting_id: setting.id, p_token: lockToken, p_lease_seconds: 240 },
    );
    if (lockError) {
      summary.errors.push(`Setting ${setting.id}: scheduler lock failed: ${lockError.message}`);
      continue;
    }
    if (!acquired) {
      summary.skipped++;
      continue;
    }
    const renewSchedulerLock = async () => {
      const { data: renewed, error: renewError } = await supabase.rpc(
        "renew_folder_autopilot_scheduler_lock",
        { p_setting_id: setting.id, p_token: lockToken, p_lease_seconds: 240 },
      );
      if (renewError) throw new Error(`Scheduler lock renewal failed: ${renewError.message}`);
      if (!renewed) throw new Error("Scheduler lock expired or was lost; stopping this setting safely.");
    };

    try {
      const { data: account, error: accountError } = await supabase
        .from("social_accounts").select("platform,is_connected")
        .eq("id", setting.social_account_id).eq("user_id", setting.user_id).maybeSingle();
      if (accountError) throw accountError;
      if (!account?.is_connected) { summary.skipped++; continue; }

      const mediaTypes = account.platform === "youtube" ? ["video"] : ["image", "video"];
      const eligible = await fetchAll<Media>((from, to) => supabase
        .from("content").select("id,media_type,created_at")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .in("status", ["draft", "ready", "published"])
        .not("media_path", "is", null).neq("media_path", "")
        .in("media_type", mediaTypes)
        .order("created_at", { ascending: true }).order("id", { ascending: true })
        .range(from, to));

      // Only the latest rotation matters; earlier rotations are finished.
      const { data: latest, error: latestError } = await supabase
        .from("content_platform_deliveries").select("rotation_number")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .order("rotation_number", { ascending: false }).limit(1).maybeSingle();
      if (latestError) throw latestError;
      const history = latest ? await fetchAll<Delivery>((from, to) => supabase
        .from("content_platform_deliveries")
        .select("id,content_id,status,rotation_number,attempts,caption,scheduled_at")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .eq("rotation_number", latest.rotation_number)
        .order("id", { ascending: true })
        .range(from, to)) : [];

      // Today's slots and how many are still open.
      const dateKey = localDateKey(now, setting.timezone);
      const bounds = localDayBounds(dateKey, setting.timezone);
      const { data: todays, error: todayError } = await supabase
        .from("content_platform_deliveries").select("scheduled_at")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .gte("scheduled_at", bounds.start).lt("scheduled_at", bounds.end)
        .in("status", COUNTED_STATUSES);
      if (todayError) throw todayError;
      const todayTimes = (todays ?? []).map((row) => row.scheduled_at as string);
      const slots = openSlots({
        slots: getDailySlots({
          dateKey,
          startTime: setting.posting_time,
          endTime: setting.window_end_time,
          count: setting.daily_posts,
          timezone: setting.timezone,
        }),
        existingTimes: todayTimes,
        remaining: setting.daily_posts - todayTimes.length,
        now,
        graceMinutes: GRACE_MINUTES,
        horizonMinutes: HORIZON_MINUTES,
      });

      const { rotation, selected, exhausted } = selectNextMedia({ eligible, history, count: slots.length });

      // Flag or clear "folder used up" for this account.
      if (exhausted !== Boolean(setting.exhausted_at)) {
        const { error: flagError } = await supabase
          .from("folder_account_autopilot_settings")
          .update({ exhausted_at: exhausted ? now.toISOString() : null })
          .eq("id", setting.id);
        if (flagError) throw flagError;
      }
      if (exhausted) summary.foldersUsedUp++;
      if (!selected.length) { summary.skipped++; continue; }

      for (const [index, item] of selected.entries()) {
        const scheduledAt = slots[index].toISOString();
        await renewSchedulerLock();
        // An item that failed or was cancelled in this rotation already has a row;
        // reuse it (and its caption) rather than inserting a duplicate.
        const previous = history.find((row) =>
          row.content_id === item.id && (row.status === "failed" || row.status === "cancelled"));
        const caption = previous?.caption?.trim()
          || await generateCaption({ supabase, userId: setting.user_id, contentId: item.id });
        await renewSchedulerLock();

        if (previous) {
          const { data: updated, error: updateError } = await supabase
            .from("content_platform_deliveries")
            .update({
              scheduled_at: scheduledAt, caption, status: "scheduled",
              claim_token: null, claim_expires_at: null, last_error: null,
              updated_at: now.toISOString(),
            })
            .eq("id", previous.id).eq("status", previous.status).select("id").maybeSingle();
          if (updateError) throw updateError;
          if (!updated) { summary.skipped++; continue; }
          const { error: historyError } = await supabase.from("content_platform_delivery_history").insert({
            delivery_id: previous.id, user_id: setting.user_id, event: "retry_scheduled",
            attempt_number: previous.attempts, details: { scheduled_at: scheduledAt },
          });
          if (historyError) summary.errors.push(`Delivery ${previous.id}: requeued, but history logging failed: ${historyError.message}`);
          summary.deliveriesRequeued++;
          continue;
        }

        const { error: insertError } = await supabase.from("content_platform_deliveries").insert({
          user_id: setting.user_id, content_id: item.id, category_id: setting.category_id,
          social_account_id: setting.social_account_id, scheduled_at: scheduledAt,
          caption, status: "scheduled", rotation_number: rotation,
        });
        if (insertError) {
          if (insertError.code === "23505") { summary.skipped++; continue; }
          throw insertError;
        }
        summary.deliveriesCreated++;
      }
    } catch (err) {
      summary.errors.push(`Setting ${setting.id}: ${err instanceof Error ? err.message : "Unknown scheduling error"}`);
    } finally {
      const { error: releaseError } = await supabase.rpc(
        "release_folder_autopilot_scheduler_lock",
        { p_setting_id: setting.id, p_token: lockToken },
      );
      if (releaseError) {
        summary.errors.push(`Setting ${setting.id}: could not release scheduler lock: ${releaseError.message}`);
      }
    }
  }
  return summary;
}
