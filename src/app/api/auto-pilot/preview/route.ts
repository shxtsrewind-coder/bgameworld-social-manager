import { connection, NextResponse } from "next/server";

import { generateCaption } from "@/lib/ai/generate-caption";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";

export const maxDuration = 180;

const TIMEZONE = "Africa/Lagos";
const MAX_PREVIEW_ITEMS = 10;

type CategorySetting = {
  category_id: string;
  posts_per_day: number;
  enabled: boolean;
};

type ContentItem = {
  id: string;
  category_id: string;
  media_type: "image" | "video";
  media_path: string;
  source_filename: string;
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

function getLagosDayBounds(date: Date) {
  const { year, month, day } = getLagosDateParts(date);
  const start = new Date(Date.UTC(year, month - 1, day, -1, 0, 0, 0));
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

function getUtcDateForLagosTime(date: Date, time: string): Date {
  const { year, month, day } = getLagosDateParts(date);
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(Date.UTC(year, month - 1, day, hours - 1, minutes, 0, 0));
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
  const earliestAllowed = new Date(Date.now() + 2 * 60 * 1000);
  const startMs = Math.max(configuredStart.getTime(), earliestAllowed.getTime());
  const endMs = configuredEnd.getTime();

  if (startMs >= endMs) return [];

  const interval = (endMs - startMs) / (count + 1);
  return Array.from(
    { length: count },
    (_, index) => new Date(startMs + interval * (index + 1)),
  );
}

export async function GET(request: Request) {
  await connection();

  try {
    const sessionClient = await createClient();
    const {
      data: { user },
      error: authError,
    } = await sessionClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    }

    const canManageAutoPilot = await userHasPermission(
      sessionClient,
      user.id,
      "manage_auto_pilot"
    );

    if (!canManageAutoPilot) {
      return NextResponse.json(
        { error: "You do not have permission to preview Auto-Pilot." },
        { status: 403 }
      );
    }

    const supabase = createAdminClient();

    const socialAccountId = new URL(request.url).searchParams.get("socialAccountId");
    if (!socialAccountId) {
      return NextResponse.json({ success: false, error: "Choose a Facebook Page first." }, { status: 400 });
    }

    const { data: socialAccount, error: socialError } = await supabase
      .from("social_accounts")
      .select("id")
      .eq("id", socialAccountId)
      .eq("user_id", user.id)
      .eq("platform", "facebook")
      .eq("is_connected", true)
      .maybeSingle();

    if (socialError || !socialAccount) {
      return NextResponse.json({ success: false, error: "That Facebook Page is not connected to this workspace." }, { status: 403 });
    }

    const { data: settings, error: settingsError } = await supabase
      .from("auto_pilot_settings")
      .select("user_id, enabled, timezone, posting_start_time, posting_end_time")
      .eq("user_id", user.id)
      .eq("social_account_id", socialAccountId)
      .maybeSingle();

    if (settingsError || !settings) {
      return NextResponse.json(
        { success: false, error: "Could not find the Auto-Pilot settings." },
        { status: 500 },
      );
    }

    if (settings.timezone !== TIMEZONE) {
      return NextResponse.json(
        { success: false, error: "Auto-Pilot preview currently supports Africa/Lagos only." },
        { status: 400 },
      );
    }

    const userId = settings.user_id as string;

    const { data: categorySettings, error: categoryError } = await supabase
      .from("auto_pilot_category_settings")
      .select("category_id, posts_per_day, enabled")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccountId)
      .eq("enabled", true)
      .gt("posts_per_day", 0);

    if (categoryError) {
      return NextResponse.json(
        { success: false, error: "Could not load category or Facebook account settings." },
        { status: 500 },
      );
    }

    const quotas = (categorySettings || []) as CategorySetting[];
    const { data: existingQueue, error: queueError } = await supabase
      .from("publishing_queue")
      .select("content_id, scheduled_at, status")
      .eq("user_id", userId)
      .eq("social_account_id", socialAccount.id);

    if (queueError) {
      return NextResponse.json(
        { success: false, error: "Could not inspect the existing publishing queue." },
        { status: 500 },
      );
    }

    const queuedRows = existingQueue || [];
    const alreadyQueued = new Set(queuedRows.map((row) => row.content_id));
    const now = new Date();
    const { start: dayStart, end: dayEnd } = getLagosDayBounds(now);
    const todaysRows = queuedRows.filter((row) => {
      const scheduled = new Date(row.scheduled_at).getTime();
      return (
        row.status !== "cancelled" &&
        scheduled >= dayStart.getTime() &&
        scheduled < dayEnd.getTime()
      );
    });

    const todaysIds = [...new Set(todaysRows.map((row) => row.content_id))];
    const todayCategoryCounts = new Map<string, number>();

    if (todaysIds.length > 0) {
      const { data: todayContent, error: todayContentError } = await supabase
        .from("content")
        .select("id, category_id")
        .eq("user_id", userId)
        .in("id", todaysIds);

      if (todayContentError) {
        return NextResponse.json(
          { success: false, error: "Could not inspect today's queued categories." },
          { status: 500 },
        );
      }

      const categoryByContent = new Map(
        (todayContent || []).map((item) => [item.id, item.category_id]),
      );

      for (const contentId of todaysIds) {
        const categoryId = categoryByContent.get(contentId);
        if (categoryId) {
          todayCategoryCounts.set(
            categoryId,
            (todayCategoryCounts.get(categoryId) || 0) + 1,
          );
        }
      }
    }

    const categoryIds = [...new Set(quotas.map((quota) => quota.category_id))];
    const { data: categories, error: categoriesError } =
      categoryIds.length > 0
        ? await supabase
            .from("content_categories")
            .select("id, name")
            .in("id", categoryIds)
        : { data: [], error: null };

    if (categoriesError) {
      console.error("Auto-Pilot preview category lookup failed:", {
        code: categoriesError.code,
        message: categoriesError.message,
        details: categoriesError.details,
        hint: categoriesError.hint,
      });
      return NextResponse.json(
        {
          success: false,
          error: "Could not load content category names.",
          diagnostic: {
            code: categoriesError.code || null,
            message: categoriesError.message || "Unknown database error",
          },
        },
        { status: 500 },
      );
    }

    const categoryNameById = new Map(
      (categories || []).map((category) => [category.id, category.name]),
    );
    const pending: Array<ContentItem & { categoryName: string }> = [];
    const categoryPreviews: Array<{
      category: string;
      dailyQuota: number;
      alreadyQueuedToday: number;
      selectedForPreview: number;
      eligibleDraftsFound: number;
    }> = [];

    for (const quota of quotas) {
      const categoryName = categoryNameById.get(quota.category_id) || "General";

      const alreadyScheduled = todayCategoryCounts.get(quota.category_id) || 0;
      const remaining = Math.min(
        MAX_PREVIEW_ITEMS,
        Math.max(0, quota.posts_per_day - alreadyScheduled),
      );

      if (remaining === 0) {
        categoryPreviews.push({
          category: categoryName,
          dailyQuota: quota.posts_per_day,
          alreadyQueuedToday: alreadyScheduled,
          selectedForPreview: 0,
          eligibleDraftsFound: 0,
        });
        continue;
      }

      const { data: drafts, error: draftsError } = await supabase
        .from("content")
        .select("id, category_id, media_type, media_path, source_filename")
        .eq("user_id", userId)
        .eq("social_account_id", socialAccountId)
        .eq("category_id", quota.category_id)
        .eq("status", "draft")
        .in("media_type", ["image", "video"])
        .not("media_path", "is", null)
        .neq("media_path", "")
        .not("source_filename", "is", null)
        .neq("source_filename", "")
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(200);

      if (draftsError) {
        categoryPreviews.push({
          category: categoryName,
          dailyQuota: quota.posts_per_day,
          alreadyQueuedToday: alreadyScheduled,
          selectedForPreview: 0,
          eligibleDraftsFound: 0,
        });
        continue;
      }

      const eligible = ((drafts || []) as ContentItem[]).filter(
        (item) => !alreadyQueued.has(item.id),
      );
      const selected = eligible.slice(0, remaining);
      pending.push(...selected.map((item) => ({ ...item, categoryName })));

      categoryPreviews.push({
        category: categoryName,
        dailyQuota: quota.posts_per_day,
        alreadyQueuedToday: alreadyScheduled,
        selectedForPreview: selected.length,
        eligibleDraftsFound: eligible.length,
      });
    }

    const slots = createScheduleSlots(
      now,
      settings.posting_start_time,
      settings.posting_end_time,
      pending.length,
    );

    const previews: Array<{
      category: string;
      mediaType: string;
      caption: string;
      proposedTime: string;
    }> = [];
    const errors: string[] = [];

    for (let index = 0; index < Math.min(pending.length, slots.length); index++) {
      const item = pending[index];

      try {
        const caption = await generateCaption({
          supabase,
          userId,
          contentId: item.id,
        });

        previews.push({
          category: item.categoryName,
          mediaType: item.media_type,
          caption,
          proposedTime: slots[index].toISOString(),
        });
      } catch {
        errors.push(`A caption could not be generated for one ${item.categoryName} draft.`);
      }
    }

    return NextResponse.json({
      success: errors.length === 0,
      readOnly: true,
      autoPilotEnabled: settings.enabled === true,
      timezone: TIMEZONE,
      postingWindow: {
        start: settings.posting_start_time,
        end: settings.posting_end_time,
      },
      categoryPreviews,
      previews,
      errors,
      databaseQueueWrites: 0,
      postsPublished: 0,
      note: "Read-only preview. Captions were generated for review; no queue records were inserted and no social posts were published.",
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Safe Auto-Pilot preview failed:", error);
    return NextResponse.json(
      { success: false, error: "The safe Auto-Pilot preview could not be completed." },
      { status: 500 },
    );
  }
}
