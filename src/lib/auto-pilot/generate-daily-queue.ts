
import "server-only";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateCaption } from "@/lib/ai/generate-caption";

const TIMEZONE = "Africa/Lagos";
const QUEUE_PAGE_SIZE = 1000;
const CONTENT_LOOKUP_BATCH_SIZE = 200;
const GENERATION_LOCK_MINUTES = 5;
const GENERATION_LOCK_HEARTBEAT_MS = 60_000;

type CategorySetting = {
  category_id: string;
  posts_per_day: number;
  enabled: boolean;
};

type AutoPilotSettings = {
  user_id: string;
  social_account_id: string;
  enabled: boolean;
  timezone: string;
  posting_start_time: string;
  posting_end_time: string;
};

type ContentItem = {
  id: string;
  category_id: string | null;
  media_type: string;
  media_path: string | null;
  created_at: string;
};

type QueueRow = {
  content_id: string;
  scheduled_at: string;
  status: string;
};

type QueueResult = {
  userId: string;
  queued: number;
  skipped: number;
  errors: string[];
};

function getLagosDateParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
  };
}

function getLagosDateKey(date: Date): string {
  const { year, month, day } = getLagosDateParts(date);

  return [
    year,
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

function getLagosDayBounds(date: Date) {
  const { year, month, day } = getLagosDateParts(date);

  // Lagos uses UTC+1 and does not observe daylight saving time.
  const start = new Date(
    Date.UTC(year, month - 1, day, -1, 0, 0, 0),
  );

  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);

  return { start, end };
}

function getUtcDateForLagosTime(date: Date, time: string): Date {
  const { year, month, day } = getLagosDateParts(date);
  const [hours, minutes] = time.split(":").map(Number);

  return new Date(
    Date.UTC(year, month - 1, day, hours - 1, minutes, 0, 0),
  );
}

function createScheduleSlots(
  date: Date,
  startTime: string,
  endTime: string,
  count: number,
): Date[] {
  if (count <= 0) return [];

  const configuredStart = getUtcDateForLagosTime(date, startTime);
  const configuredEnd = getUtcDateForLagosTime(date, endTime);

  // Leave a small buffer so a newly queued post is not immediately due.
  const earliestAllowed = new Date(Date.now() + 2 * 60 * 1000);

  const startMs = Math.max(
    configuredStart.getTime(),
    earliestAllowed.getTime(),
  );

  const endMs = configuredEnd.getTime();

  if (startMs >= endMs) return [];

  const interval = (endMs - startMs) / (count + 1);

  return Array.from({ length: count }, (_, index) => {
    return new Date(startMs + interval * (index + 1));
  });
}

async function getAllQueueRows(
  supabase: SupabaseClient,
  userId: string,
  socialAccountId: string,
): Promise<QueueRow[]> {
  const rows: QueueRow[] = [];

  for (let offset = 0; ; offset += QUEUE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from("publishing_queue")
      .select("content_id, scheduled_at, status")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccountId)
      .range(offset, offset + QUEUE_PAGE_SIZE - 1);

    if (error) {
      throw new Error(
        `Could not inspect publishing queue: ${error.message}`,
      );
    }

    const page = (data || []) as QueueRow[];
    rows.push(...page);

    if (page.length < QUEUE_PAGE_SIZE) break;
  }

  return rows;
}

async function getContentCategoryMap(
  supabase: SupabaseClient,
  userId: string,
  socialAccountId: string,
  contentIds: string[],
): Promise<Map<string, string>> {
  const categoryMap = new Map<string, string>();

  for (
    let offset = 0;
    offset < contentIds.length;
    offset += CONTENT_LOOKUP_BATCH_SIZE
  ) {
    const batch = contentIds.slice(
      offset,
      offset + CONTENT_LOOKUP_BATCH_SIZE,
    );

    const { data, error } = await supabase
      .from("content")
      .select("id, category_id")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccountId)
      .in("id", batch);

    if (error) {
      throw new Error(
        `Could not load queued content categories: ${error.message}`,
      );
    }

    for (const item of data || []) {
      if (item.category_id) {
        categoryMap.set(item.id, item.category_id);
      }
    }
  }

  return categoryMap;
}

// Fetch enough eligible drafts without stopping at the first 1,000 records.
// Cancelled content remains blocked because alreadyQueued includes every
// existing queue row, regardless of its status.
async function getEligibleContentItems(
  supabase: SupabaseClient,
  userId: string,
  socialAccountId: string,
  categoryId: string,
  alreadyQueued: Set<string>,
  requiredCount: number,
): Promise<ContentItem[]> {
  const available: ContentItem[] = [];

  for (
    let offset = 0;
    available.length < requiredCount;
    offset += CONTENT_LOOKUP_BATCH_SIZE
  ) {
    const { data, error } = await supabase
      .from("content")
      .select("id, category_id, media_type, media_path, created_at")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccountId)
      .eq("category_id", categoryId)
      .eq("status", "draft")
      .not("media_path", "is", null)
      .not("source_filename", "is", null)
      .in("media_type", ["image", "video"])
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + CONTENT_LOOKUP_BATCH_SIZE - 1);

    if (error) {
      throw new Error(
        `Could not load category media ${categoryId}: ${error.message}`,
      );
    }

    const page = (data || []) as ContentItem[];

    for (const item of page) {
      if (!alreadyQueued.has(item.id)) {
        available.push(item);
      }

      if (available.length >= requiredCount) {
        break;
      }
    }

    if (page.length < CONTENT_LOOKUP_BATCH_SIZE) {
      break;
    }
  }

  return available;
}

export async function generateDailyQueueForUser({
  supabase,
  userId,
  socialAccountId,
}: {
  supabase: SupabaseClient;
  userId: string;
  socialAccountId: string;
}): Promise<QueueResult> {
  const result: QueueResult = {
    userId,
    queued: 0,
    skipped: 0,
    errors: [],
  };

  const { data: settings, error: settingsError } = await supabase
    .from("auto_pilot_settings")
    .select(
      "user_id, enabled, timezone, posting_start_time, posting_end_time",
    )
    .eq("user_id", userId)
    .eq("social_account_id", socialAccountId)
    .maybeSingle();

  if (settingsError) {
    throw new Error(
      `Could not load Auto-Pilot settings: ${settingsError.message}`,
    );
  }

  if (!settings || !settings.enabled) return result;

  const autoSettings = settings as AutoPilotSettings;

  if (autoSettings.timezone !== TIMEZONE) {
    throw new Error(
      "Auto-Pilot currently supports Africa/Lagos timezone only.",
    );
  }

  const { data: categorySettings, error: categorySettingsError } =
    await supabase
      .from("auto_pilot_category_settings")
      .select("category_id, posts_per_day, enabled")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccountId)
      .eq("enabled", true)
      .gt("posts_per_day", 0);

  if (categorySettingsError) {
    throw new Error(
      `Could not load category settings: ${categorySettingsError.message}`,
    );
  }

  const quotas = (categorySettings || []) as CategorySetting[];

  if (quotas.length === 0) return result;

  const { data: socialAccount, error: socialError } = await supabase
    .from("social_accounts")
    .select("id")
    .eq("id", socialAccountId)
    .eq("user_id", userId)
    .eq("platform", "facebook")
    .eq("is_connected", true)
    .maybeSingle();

  if (socialError) {
    throw new Error(`Could not verify Facebook Page: ${socialError.message}`);
  }

  if (!socialAccount) {
    result.errors.push("This Facebook Page is not connected.");
    return result;
  }
  const now = new Date();
  const generationDate = getLagosDateKey(now);

  // Each run owns a unique lease token so an expired worker cannot
  // renew or finish a lock that has since been reclaimed by another run.
  const leaseToken = randomUUID();

  // Acquire the daily generation lock before doing queue-generation work.
  const { data: lockAcquired, error: lockError } = await supabase.rpc(
    "try_acquire_auto_pilot_generation_lock",
    {
      p_user_id: userId,
      p_social_account_id: socialAccountId,
      p_generation_date: generationDate,
      p_lock_minutes: GENERATION_LOCK_MINUTES,
      p_lease_token: leaseToken,
    },
  );

  if (lockError) {
    throw new Error(
      `Could not acquire daily generation lock: ${lockError.message}`,
    );
  }

  if (lockAcquired !== true) {
    console.info(
      `Auto-Pilot generation already started or completed for ${userId} on ${generationDate}.`,
    );

    result.skipped += 1;
    return result;
  }

  let lockStatus: "completed" | "failed" = "completed";
  let leaseLost = false;
  let heartbeatPromise: Promise<void> | null = null;

  const renewLock = (): Promise<void> => {
    if (heartbeatPromise) return heartbeatPromise;

    heartbeatPromise = (async () => {
      try {
        const { data, error } = await supabase.rpc(
          "heartbeat_auto_pilot_generation_lock",
          {
            p_user_id: userId,
            p_social_account_id: socialAccountId,
            p_generation_date: generationDate,
            p_lease_token: leaseToken,
            p_lock_minutes: GENERATION_LOCK_MINUTES,
          },
        );

        if (error || data !== true) {
          leaseLost = true;
          console.error(
            `Auto-Pilot generation lease was lost for ${userId}:`,
            error?.message ?? "The heartbeat was not accepted.",
          );
        }
      } catch (error) {
        leaseLost = true;
        console.error(
          `Auto-Pilot generation heartbeat failed for ${userId}:`,
          error instanceof Error ? error.message : "Unknown heartbeat error",
        );
      }
    })().finally(() => {
      heartbeatPromise = null;
    });

    return heartbeatPromise;
  };

  const assertLease = async () => {
    await renewLock();

    if (leaseLost) {
      throw new Error("Auto-Pilot generation lease was lost; stopping this run.");
    }
  };

  const heartbeatTimer = setInterval(() => {
    void renewLock();
  }, GENERATION_LOCK_HEARTBEAT_MS);

  try {
    const { start: dayStart, end: dayEnd } = getLagosDayBounds(now);

    // Load existing queue entries so repeated cron runs cannot
    // schedule the same content again.
    const existingQueueRows = await getAllQueueRows(
      supabase,
      userId,
      socialAccountId,
    );

    // Intentionally includes cancelled entries to prevent re-queueing.
    const alreadyQueued = new Set(
      existingQueueRows.map((row) => row.content_id),
    );

    // Count today's queue entries against each category's daily quota.
    // Cancelled entries do not consume today's quota.
    const todaysQueueRows = existingQueueRows.filter((row) => {
      const scheduledTime = new Date(row.scheduled_at).getTime();

      return (
        row.status !== "cancelled" &&
        scheduledTime >= dayStart.getTime() &&
        scheduledTime < dayEnd.getTime()
      );
    });

    const todaysContentIds = [
      ...new Set(todaysQueueRows.map((row) => row.content_id)),
    ];

    const todaysCategoryMap = await getContentCategoryMap(
      supabase,
      userId,
      socialAccountId,
      todaysContentIds,
    );

    const categoryCounts = new Map<string, number>();

    for (const contentId of todaysContentIds) {
      const categoryId = todaysCategoryMap.get(contentId);

      if (categoryId) {
        categoryCounts.set(
          categoryId,
          (categoryCounts.get(categoryId) || 0) + 1,
        );
      }
    }

    // Collect eligible posts from every category first.
    const pendingPosts: ContentItem[] = [];

    for (const quota of quotas) {
      const alreadyScheduled =
        categoryCounts.get(quota.category_id) || 0;

      const remaining = Math.max(
        0,
        quota.posts_per_day - alreadyScheduled,
      );

      if (remaining === 0) continue;

      try {
        const available = await getEligibleContentItems(
          supabase,
          userId,
          socialAccountId,
          quota.category_id,
          alreadyQueued,
          remaining,
        );

        if (available.length < remaining) {
          result.skipped += remaining - available.length;
        }

        pendingPosts.push(...available);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Unknown content lookup error";

        result.errors.push(message);
      }
    }

    // Generate one shared schedule across all categories.
    const sharedSlots = createScheduleSlots(
      now,
      autoSettings.posting_start_time,
      autoSettings.posting_end_time,
      pendingPosts.length,
    );

    if (sharedSlots.length < pendingPosts.length) {
      result.skipped += pendingPosts.length - sharedSlots.length;
    }

    // Generate captions and insert posts at their assigned times.
    for (let index = 0; index < sharedSlots.length; index++) {
      const content = pendingPosts[index];
      const scheduledAt = sharedSlots[index];

      try {
        await assertLease();

        const caption = await generateCaption({
          supabase,
          userId,
          contentId: content.id,
        });

        // Confirm ownership again after the potentially slow AI request.
        await assertLease();

        // Auto-Pilot may have been switched off while caption generation ran.
        // Fail closed and allow a later enabled run to resume the remaining quota.
        const { data: latestSettings, error: latestSettingsError } =
          await supabase
            .from("auto_pilot_settings")
            .select("enabled")
            .eq("user_id", userId)
            .eq("social_account_id", socialAccountId)
            .maybeSingle();

        if (latestSettingsError) {
          throw new Error("Could not recheck Auto-Pilot before queue insertion.");
        }

        if (!latestSettings || latestSettings.enabled !== true) {
          lockStatus = "failed";
          break;
        }

        const { error: insertError } = await supabase
          .from("publishing_queue")
          .insert({
            user_id: userId,
            content_id: content.id,
            social_account_id: socialAccountId,
            caption,
            scheduled_at: scheduledAt.toISOString(),
            status: "scheduled",
            attempts: 0,
          });

        if (insertError) {
          if (insertError.code === "23505") {
            result.skipped++;
            alreadyQueued.add(content.id);
            continue;
          }

          throw new Error(insertError.message);
        }

        alreadyQueued.add(content.id);
        result.queued++;
      } catch (error) {
        // Losing the lease is fatal for this worker; do not continue trying
        // to queue items after another run may have taken ownership.
        if (leaseLost) {
          throw error;
        }

        const message =
          error instanceof Error
            ? error.message
            : "Unknown queue error";

        result.errors.push(`Content ${content.id}: ${message}`);
      }
    }

    // Confirm the lease is still ours even when there were no posts to insert.
    await assertLease();

    if (result.errors.length > 0) {
      lockStatus = "failed";
    }

    return result;
  } catch (error) {
    lockStatus = "failed";
    throw error;
  } finally {
    clearInterval(heartbeatTimer);

    // Wait for any in-flight heartbeat before releasing this exact lease.
    if (heartbeatPromise) {
      await heartbeatPromise;
    }

    // Always attempt to finish the lock, even if generation throws.
    const { data: lockFinished, error: finishError } = await supabase.rpc(
      "finish_auto_pilot_generation_lock",
      {
        p_user_id: userId,
        p_social_account_id: socialAccountId,
        p_generation_date: generationDate,
        p_status: lockStatus,
        p_lease_token: leaseToken,
      },
    );

    if (finishError || lockFinished !== true) {
      console.error(
        `Could not confirm completion of Auto-Pilot generation lock for ${userId}:`,
        finishError?.message ?? "The lock function did not confirm a successful update.",
      );
    }
  }
}

export async function generateDailyQueuesForEnabledUsers({
  supabase,
}: {
  supabase: SupabaseClient;
}): Promise<QueueResult[]> {
  const { data: enabledSettings, error } = await supabase
    .from("auto_pilot_settings")
    .select("user_id, social_account_id")
    .eq("enabled", true);

  if (error) {
    throw new Error(
      `Could not load enabled Auto-Pilot users: ${error.message}`,
    );
  }

  const results: QueueResult[] = [];

  for (const setting of enabledSettings || []) {
    try {
      const result = await generateDailyQueueForUser({
        supabase,
        userId: setting.user_id,
        socialAccountId: setting.social_account_id,
      });

      results.push(result);
    } catch (error) {
      results.push({
        userId: setting.user_id,
        queued: 0,
        skipped: 0,
        errors: [
          error instanceof Error
            ? error.message
            : "Unknown scheduler error",
        ],
      });
    }
  }

  return results;
}