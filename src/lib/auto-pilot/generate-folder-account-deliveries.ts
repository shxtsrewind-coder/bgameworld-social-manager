import "server-only";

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
  content_id: string;
  status: string;
  rotation_number: number;
  published_at: string | null;
};

function localDateKey(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function scheduledInstant(dateKey: string, time: string, timezone: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const [hour, minute] = time.slice(0, 5).split(":").map(Number);
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = targetUtc;

  // Resolve the IANA-zone offset using Intl; iterate to handle DST boundaries.
  for (let i = 0; i < 3; i++) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const v = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const represented = Date.UTC(
      Number(v.year), Number(v.month) - 1, Number(v.day),
      Number(v.hour), Number(v.minute), Number(v.second),
    );
    guess += targetUtc - represented;
  }
  return new Date(guess).toISOString();
}

export type FolderAutopilotSummary = {
  settingsProcessed: number;
  deliveriesCreated: number;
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
    settingsProcessed: 0,
    deliveriesCreated: 0,
    skipped: 0,
    errors: [],
  };

  const { data: settings, error: settingsError } = await supabase
    .from("folder_account_autopilot_settings")
    .select("id,user_id,category_id,social_account_id,daily_videos,daily_images,posting_time,timezone")
    .eq("enabled", true);

  if (settingsError) throw new Error(`Could not load folder Auto-Pilot settings: ${settingsError.message}`);

  for (const setting of (settings ?? []) as Setting[]) {
    summary.settingsProcessed++;
    try {
      const dateKey = localDateKey(now, setting.timezone);
      const scheduledAt = scheduledInstant(dateKey, setting.posting_time, setting.timezone);
      const { data: account, error: accountError } = await supabase
        .from("social_accounts")
        .select("platform,is_connected")
        .eq("id", setting.social_account_id)
        .eq("user_id", setting.user_id)
        .maybeSingle();
      if (accountError) throw accountError;
      if (!account?.is_connected) {
        summary.skipped++;
        continue;
      }

      const videoQuota = setting.daily_videos;
      const imageQuota = account.platform === "youtube" ? 0 : setting.daily_images;
      if (videoQuota + imageQuota === 0) {
        summary.skipped++;
        continue;
      }

      // Count existing scheduled/processing/published items for this account,
      // folder and local posting day. This makes repeated cron invocations idempotent.
      const dayStart = new Date(new Date(scheduledAt).getTime() - 36 * 60 * 60 * 1000).toISOString();
      const dayEnd = new Date(new Date(scheduledAt).getTime() + 36 * 60 * 60 * 1000).toISOString();
      const { data: todays, error: todaysError } = await supabase
        .from("content_platform_deliveries")
        .select("id,scheduled_at,status")
        .eq("user_id", setting.user_id)
        .eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .gte("scheduled_at", dayStart)
        .lt("scheduled_at", dayEnd)
        .in("status", ["scheduled", "processing", "published", "uncertain"]);
      if (todaysError) throw todaysError;
      if ((todays ?? []).length >= videoQuota + imageQuota) {
        summary.skipped++;
        continue;
      }

      const { data: history, error: historyError } = await supabase
        .from("content_platform_deliveries")
        .select("content_id,status,rotation_number,published_at")
        .eq("user_id", setting.user_id)
        .eq("category_id", setting.category_id)
        .eq("social_account_id", setting.social_account_id)
        .order("rotation_number", { ascending: false });
      if (historyError) throw historyError;

      const deliveries = (history ?? []) as Delivery[];
      const currentRotation = Math.max(1, ...deliveries.map((row) => row.rotation_number));
      const usedThisRotation = new Set(
        deliveries.filter((row) => row.rotation_number === currentRotation && row.status === "published")
          .map((row) => row.content_id),
      );

      const { data: media, error: mediaError } = await supabase
        .from("content")
        .select("id,media_type,media_path,created_at")
        .eq("user_id", setting.user_id)
        .eq("category_id", setting.category_id)
        .in("status", ["draft", "ready"])
        .not("media_path", "is", null)
        .in("media_type", account.platform === "youtube" ? ["video"] : ["image", "video"])
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (mediaError) throw mediaError;

      const eligible = (media ?? []) as Media[];
      let rotation = currentRotation;
      let available = eligible.filter((item) =>
        !usedThisRotation.has(item.id) &&
        !(deliveries.some((d) => d.content_id === item.id && d.rotation_number === rotation &&
          ["scheduled", "processing", "published", "uncertain"].includes(d.status)))
      );

      // Start a fresh rotation only after every eligible item has succeeded.
      if (available.length === 0 && eligible.length > 0 && usedThisRotation.size >= eligible.length) {
        rotation++;
        available = eligible;
      }

      const alreadyCounted = (todays ?? []).length;
      const remaining = Math.max(0, videoQuota + imageQuota - alreadyCounted);
      const alreadyToday = new Set(
        deliveries.filter((d) => d.rotation_number === rotation &&
          d.status !== "failed" && d.status !== "cancelled").map((d) => d.content_id),
      );
      available = available.filter((item) => !alreadyToday.has(item.id));

      const selected: Media[] = [];
      const takeType = (type: "video" | "image", count: number) => {
        for (const item of available) {
          if (selected.length >= remaining || count <= 0) break;
          if (item.media_type === type && !selected.some((chosen) => chosen.id === item.id)) {
            selected.push(item);
            count--;
          }
        }
      };
      takeType("video", videoQuota);
      takeType("image", imageQuota);

      if (selected.length === 0) {
        summary.skipped++;
        continue;
      }

      for (const item of selected) {
        const caption = await generateCaption({
          supabase,
          userId: setting.user_id,
          contentId: item.id,
        });
        const { error: insertError } = await supabase
          .from("content_platform_deliveries")
          .insert({
            user_id: setting.user_id,
            content_id: item.id,
            category_id: setting.category_id,
            social_account_id: setting.social_account_id,
            scheduled_at: scheduledAt,
            caption,
            status: "scheduled",
            rotation_number: rotation,
          });
        if (insertError) {
          if (insertError.code === "23505") {
            summary.skipped++;
            continue;
          }
          throw insertError;
        }
        summary.deliveriesCreated++;
      }
    } catch (error) {
      summary.errors.push(
        `Setting ${setting.id}: ${error instanceof Error ? error.message : "Unknown scheduling error"}`,
      );
    }
  }
  return summary;
}
