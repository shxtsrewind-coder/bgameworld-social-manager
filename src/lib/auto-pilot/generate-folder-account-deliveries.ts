import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { generateCaption } from "@/lib/ai/generate-caption";

type Setting = {
  id: string;
  user_id: string;
  category_id: string;
  social_account_id: string;
  daily_videos: number;
  daily_images: number;
  posting_time: string;
  timezone: string;
};

type Media = {
  id: string;
  media_type: "image" | "video";
  media_path: string;
  created_at: string;
};

type Delivery = {
  id: string;
  content_id: string;
  status: string;
  rotation_number: number;
  scheduled_at: string;
};

const COUNTED_STATUSES = ["scheduled", "processing", "published", "uncertain"];

function localDateKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function zonedInstant(dateKey: string, time: string, timezone: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  const [hour, minute] = time.slice(0, 5).split(":").map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const v = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const represented = Date.UTC(
      Number(v.year), Number(v.month) - 1, Number(v.day),
      Number(v.hour), Number(v.minute), Number(v.second),
    );
    guess += target - represented;
  }
  return new Date(guess);
}

function localDayBounds(dateKey: string, timezone: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1));
  const nextKey = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, "0")}-${String(nextDate.getUTCDate()).padStart(2, "0")}`;
  return {
    start: zonedInstant(dateKey, "00:00", timezone).toISOString(),
    end: zonedInstant(nextKey, "00:00", timezone).toISOString(),
  };
}

export type FolderAutopilotSummary = {
  settingsProcessed: number;
  deliveriesCreated: number;
  deliveriesRequeued: number;
  skipped: number;
  errors: string[];
};

export async function generateFolderAccountDeliveries({
  supabase,
  now = new Date(),
}: {
  supabase: SupabaseClient;
  now?: Date;
}): Promise<FolderAutopilotSummary> {
  const summary: FolderAutopilotSummary = {
    settingsProcessed: 0, deliveriesCreated: 0, deliveriesRequeued: 0,
    skipped: 0, errors: [],
  };

  const { data: settings, error } = await supabase
    .from("folder_account_autopilot_settings")
    .select("id,user_id,category_id,social_account_id,daily_videos,daily_images,posting_time,timezone")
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
      await renewSchedulerLock();
      const dateKey = localDateKey(now, setting.timezone);
      const scheduledAt = zonedInstant(dateKey, setting.posting_time, setting.timezone);
      const { data: account, error: accountError } = await supabase
        .from("social_accounts").select("platform,is_connected")
        .eq("id", setting.social_account_id).eq("user_id", setting.user_id).maybeSingle();
      if (accountError) throw accountError;
      if (!account?.is_connected) { summary.skipped++; continue; }

      const videoQuota = setting.daily_videos;
      const imageQuota = account.platform === "youtube" ? 0 : setting.daily_images;
      if (videoQuota + imageQuota === 0) { summary.skipped++; continue; }

      const bounds = localDayBounds(dateKey, setting.timezone);
      const { data: todays, error: todayError } = await supabase
        .from("content_platform_deliveries")
        .select("id,content_id,status,rotation_number,scheduled_at")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .gte("scheduled_at", bounds.start).lt("scheduled_at", bounds.end)
        .in("status", COUNTED_STATUSES);
      if (todayError) throw todayError;

      const todayRows = (todays ?? []) as Delivery[];
      const todayContentIds = [...new Set(todayRows.map((row) => row.content_id))];
      let todayVideos = 0;
      let todayImages = 0;
      if (todayContentIds.length) {
        const { data: todayMedia, error: todayMediaError } = await supabase
          .from("content").select("id,media_type").in("id", todayContentIds).eq("user_id", setting.user_id);
        if (todayMediaError) throw todayMediaError;
        const mediaTypes = new Map((todayMedia ?? []).map((item) => [item.id, item.media_type]));
        // Count delivery rows, not unique content IDs: the same item may legitimately
        // appear in a later rotation on the same local day and still consumes quota.
        for (const delivery of todayRows) {
          const mediaType = mediaTypes.get(delivery.content_id);
          if (mediaType === "video") todayVideos++;
          if (mediaType === "image") todayImages++;
        }
      }
      const remainingVideos = Math.max(0, videoQuota - todayVideos);
      const remainingImages = Math.max(0, imageQuota - todayImages);
      if (remainingVideos + remainingImages === 0) { summary.skipped++; continue; }

      const { data: allRows, error: historyError } = await supabase
        .from("content_platform_deliveries")
        .select("id,content_id,status,rotation_number,scheduled_at")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .order("rotation_number", { ascending: true });
      if (historyError) throw historyError;
      const history = (allRows ?? []) as Delivery[];

      const { data: media, error: mediaError } = await supabase
        .from("content").select("id,media_type,media_path,created_at")
        .eq("user_id", setting.user_id).eq("category_id", setting.category_id)
        .in("status", ["draft", "ready", "published"])
        .not("media_path", "is", null).neq("media_path", "")
        .in("media_type", account.platform === "youtube" ? ["video"] : ["image", "video"])
        .order("created_at", { ascending: true }).order("id", { ascending: true });
      if (mediaError) throw mediaError;

      const eligible = (media ?? []) as Media[];
      if (!eligible.length) { summary.skipped++; continue; }

      const latestRotation = Math.max(1, ...history.map((row) => row.rotation_number));
      const currentRotationRows = history.filter((row) => row.rotation_number === latestRotation);
      const successfulIds = new Set(currentRotationRows.filter((row) => row.status === "published").map((row) => row.content_id));
      const reservedIds = new Set(currentRotationRows.filter((row) =>
        ["scheduled", "processing", "uncertain"].includes(row.status),
      ).map((row) => row.content_id));

      let rotation = latestRotation;
      let available = eligible.filter((item) => !successfulIds.has(item.id) && !reservedIds.has(item.id));
      // A new cycle starts only when every currently eligible item succeeded.
      if (!available.length && eligible.every((item) => successfulIds.has(item.id))) {
        rotation = latestRotation + 1;
        available = eligible;
      }

      const selected: Media[] = [];
      for (const item of available) {
        if (item.media_type === "video" && selected.filter((x) => x.media_type === "video").length < remainingVideos) selected.push(item);
        if (item.media_type === "image" && selected.filter((x) => x.media_type === "image").length < remainingImages) selected.push(item);
        if (selected.filter((x) => x.media_type === "video").length >= remainingVideos &&
            selected.filter((x) => x.media_type === "image").length >= remainingImages) break;
      }

      for (const item of selected) {
        await renewSchedulerLock();
        const failed = history.find((row) =>
          row.content_id === item.id && row.rotation_number === rotation && row.status === "failed",
        );
        const caption = await generateCaption({ supabase, userId: setting.user_id, contentId: item.id });
        await renewSchedulerLock();

        if (failed) {
          const { data: updated, error: updateError } = await supabase
            .from("content_platform_deliveries")
            .update({
              scheduled_at: scheduledAt.toISOString(), caption, status: "scheduled",
              attempts: 0, claim_token: null, claim_expires_at: null, last_error: null,
              updated_at: now.toISOString(),
            })
            .eq("id", failed.id).eq("status", "failed").select("id").maybeSingle();
          if (updateError) throw updateError;
          if (updated) summary.deliveriesRequeued++;
          else summary.skipped++;
          continue;
        }

        const { error: insertError } = await supabase.from("content_platform_deliveries").insert({
          user_id: setting.user_id, content_id: item.id, category_id: setting.category_id,
          social_account_id: setting.social_account_id, scheduled_at: scheduledAt.toISOString(),
          caption, status: "scheduled", rotation_number: rotation,
        });
        if (insertError) {
          if (insertError.code === "23505") { summary.skipped++; continue; }
          throw insertError;
        }
        summary.deliveriesCreated++;
      }
      if (!selected.length) summary.skipped++;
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
