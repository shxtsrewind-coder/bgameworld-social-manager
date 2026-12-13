import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildTodaySchedule, daysOfContentLeft, postLink } from "@/lib/auto-pilot/dashboard-schedule.mjs";
import type { ScheduleDelivery, ScheduleSetting } from "@/lib/auto-pilot/dashboard-schedule.mjs";
import { localDateKey, nextSlotAfter, zonedInstant } from "@/lib/auto-pilot/posting-slot.mjs";
import { MAX_FAILED_ATTEMPTS } from "@/lib/auto-pilot/rotation-selection.mjs";
import { summarizeGrowth } from "@/lib/stats/growth.mjs";
import type { StatsRow } from "@/lib/stats/growth.mjs";

const DISPLAY_TIMEZONE = "Africa/Lagos";
const TIMER_STALE_MINUTES = 15;
const LOW_CONTENT_DAYS = 3;

type Account = { id: string; platform: string; account_name: string | null; is_connected: boolean };
type Setting = ScheduleSetting;
type Delivery = ScheduleDelivery & {
  content_id: string;
  platform_post_id: string | null;
  published_at: string | null;
  attempts: number;
  updated_at: string;
};
type Status = {
  setting_id: string; total_items: number; posted: number; scheduled: number;
  next_scheduled_at: string | null; last_published_at: string | null;
  skipped_failures: number; needs_review: number; last_error: string | null;
};
type Attention = { level: "error" | "warning" | "info"; title: string; detail: string; action?: "auto-pilot" | "social-accounts" };

const DELIVERY_COLUMNS = "id,content_id,category_id,social_account_id,scheduled_at,status,last_error,platform_post_id,published_at,attempts,updated_at";
const platformName = (value: string) => value === "youtube" ? "YouTube" : value === "instagram" ? "Instagram" : value === "facebook" ? "Facebook" : value;
const timeLabel = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: DISPLAY_TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/**
 * Everything the dashboard tracks for folder auto-posting, in one response:
 * headline numbers, today's schedule, accounts, folders, recent results,
 * timer health and a "needs attention" list. Read-only.
 */
export async function GET(request: Request) {
  await connection();
  try {
    const supabase = await createClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });

    const recentLimit = Math.min(300, Math.max(10, Number(new URL(request.url).searchParams.get("recent")) || 30));
    const admin = createAdminClient();
    const now = new Date();
    const todayKey = localDateKey(now, DISPLAY_TIMEZONE);
    const todayStart = zonedInstant(todayKey, "00:00", DISPLAY_TIMEZONE).toISOString();
    const windowStart = new Date(now.getTime() - 36 * 3600 * 1000).toISOString();
    const windowEnd = new Date(now.getTime() + 36 * 3600 * 1000).toISOString();
    const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
    const statsFrom = new Date(now.getTime() - 40 * 24 * 3600 * 1000).toISOString().slice(0, 10);

    const [accountsResult, settingsResult, statusResult, windowResult, recentResult, todayCount, weekCount, runResult, statsResult, weekPostsResult] = await Promise.all([
      admin.from("social_accounts").select("id,platform,account_name,is_connected").eq("user_id", user.id).in("platform", ["facebook", "instagram", "youtube"]).order("platform"),
      admin.from("folder_account_autopilot_settings").select("id,category_id,social_account_id,daily_posts,posting_time,window_end_time,timezone,enabled,exhausted_at").eq("user_id", user.id),
      admin.rpc("folder_autopilot_status", { p_user_id: user.id, p_max_failed_attempts: MAX_FAILED_ATTEMPTS }),
      admin.from("content_platform_deliveries").select(DELIVERY_COLUMNS).eq("user_id", user.id).gte("scheduled_at", windowStart).lte("scheduled_at", windowEnd).order("scheduled_at").limit(1000),
      admin.from("content_platform_deliveries").select(DELIVERY_COLUMNS).eq("user_id", user.id)
        .or("status.in.(published,failed,uncertain),and(status.eq.cancelled,last_error.not.is.null)")
        .order("updated_at", { ascending: false }).limit(recentLimit),
      admin.from("content_platform_deliveries").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("status", "published").gte("published_at", todayStart),
      admin.from("content_platform_deliveries").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("status", "published").gte("published_at", weekAgo),
      admin.from("autopilot_runs").select("started_at,finished_at,summary,error").order("started_at", { ascending: false }).limit(1).maybeSingle(),
      admin.from("social_account_stats").select("social_account_id,captured_on,followers,views,media_count,updated_at").eq("user_id", user.id).gte("captured_on", statsFrom).order("captured_on").limit(5000),
      admin.from("content_platform_deliveries").select("social_account_id").eq("user_id", user.id).eq("status", "published").gte("published_at", weekAgo).limit(5000),
    ]);
    for (const result of [accountsResult, settingsResult, statusResult, windowResult, recentResult, todayCount, weekCount, weekPostsResult]) {
      if (result.error) throw result.error;
    }

    const accounts = (accountsResult.data ?? []) as Account[];
    const settings = (settingsResult.data ?? []) as Setting[];
    const windowRows = (windowResult.data ?? []) as Delivery[];
    const recentRows = (recentResult.data ?? []) as Delivery[];
    const statusById = new Map(((statusResult.data ?? []) as Status[]).map((row) => [row.setting_id, row]));
    const accountById = new Map(accounts.map((account) => [account.id, account]));

    const folderIds = [...new Set(settings.map((setting) => setting.category_id))];
    const contentIds = [...new Set([...windowRows, ...recentRows].map((row) => row.content_id))];
    const [foldersResult, contentResult] = await Promise.all([
      folderIds.length ? admin.from("content_categories").select("id,name").in("id", folderIds) : Promise.resolve({ data: [], error: null }),
      // Batched so a busy day never makes the request URL too long.
      Promise.all(Array.from({ length: Math.ceil(contentIds.length / 150) }, (_, index) =>
        admin.from("content").select("id,title,media_type").in("id", contentIds.slice(index * 150, index * 150 + 150))))
        .then((pages) => {
          const failed = pages.find((page) => page.error);
          return { data: pages.flatMap((page) => page.data ?? []), error: failed?.error ?? null };
        }),
    ]);
    if (foldersResult.error) throw foldersResult.error;
    if (contentResult.error) throw contentResult.error;
    const folderName = new Map(((foldersResult.data ?? []) as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]));
    const contentById = new Map(((contentResult.data ?? []) as Array<{ id: string; title: string | null; media_type: string | null }>).map((row) => [row.id, row]));
    const settingById = new Map(settings.map((setting) => [setting.id, setting]));
    const deliveryById = new Map([...windowRows, ...recentRows].map((row) => [row.id, row]));

    const describe = (row: Delivery) => {
      const account = accountById.get(row.social_account_id);
      const content = contentById.get(row.content_id);
      return {
        accountId: row.social_account_id,
        folderName: folderName.get(row.category_id) ?? "Folder",
        title: content?.title || "Untitled",
        mediaType: content?.media_type ?? null,
        link: row.status === "published" && account ? postLink({ platform: account.platform, platformPostId: row.platform_post_id, accountName: account.account_name }) : null,
        error: row.status === "published" ? null : row.last_error,
      };
    };

    // Today's schedule.
    const today = buildTodaySchedule({ settings, deliveries: windowRows, now }).map((entry) => {
      const setting = settingById.get(entry.settingId)!;
      const row = entry.deliveryId ? deliveryById.get(entry.deliveryId) : undefined;
      return {
        key: entry.key, at: entry.at, state: entry.state,
        ...(row ? describe(row) : { accountId: setting.social_account_id, folderName: folderName.get(setting.category_id) ?? "Folder", title: null, mediaType: null, link: null, error: null }),
      };
    });

    // Per folder/account pair.
    const folders = settings.map((setting) => {
      const status = statusById.get(setting.id);
      const totalItems = status?.total_items ?? 0;
      const posted = status?.posted ?? 0;
      const scheduled = status?.scheduled ?? 0;
      const left = daysOfContentLeft({ totalItems, posted, scheduled, dailyPosts: setting.daily_posts });
      let nextPostAt: string | null = null;
      if (setting.enabled && !setting.exhausted_at) {
        const slot = nextSlotAfter({ now, startTime: setting.posting_time, endTime: setting.window_end_time, count: setting.daily_posts, timezone: setting.timezone });
        nextPostAt = [status?.next_scheduled_at, slot?.toISOString()].filter((value): value is string => Boolean(value)).sort()[0] ?? null;
      }
      return {
        settingId: setting.id, folderId: setting.category_id, folderName: folderName.get(setting.category_id) ?? "Folder",
        accountId: setting.social_account_id, enabled: setting.enabled, exhausted: Boolean(setting.exhausted_at),
        dailyPosts: setting.daily_posts, startTime: setting.posting_time.slice(0, 5), endTime: setting.window_end_time.slice(0, 5), timezone: setting.timezone,
        totalItems, posted, scheduled, remaining: left.remaining, daysLeft: left.days, nextPostAt,
        lastPublishedAt: status?.last_published_at ?? null, skippedFailures: status?.skipped_failures ?? 0,
        needsReview: status?.needs_review ?? 0, lastError: status?.last_error ?? null,
      };
    });

    // Follower/subscriber growth per account.
    const statsRows = statsResult.error ? [] : ((statsResult.data ?? []) as Array<StatsRow & { social_account_id: string }>);
    const postsThisWeek = new Map<string, number>();
    for (const row of (weekPostsResult.data ?? []) as Array<{ social_account_id: string }>) {
      postsThisWeek.set(row.social_account_id, (postsThisWeek.get(row.social_account_id) ?? 0) + 1);
    }

    // Per account.
    const accountRows = accounts.map((account) => {
      const mine = folders.filter((folder) => folder.accountId === account.id);
      const on = mine.filter((folder) => folder.enabled);
      const todays = today.filter((entry) => entry.accountId === account.id);
      const lastPost = recentRows.find((row) => row.social_account_id === account.id && row.status === "published");
      return {
        id: account.id, platform: account.platform, name: account.account_name || platformName(account.platform),
        connected: account.is_connected,
        folders: on.map((folder) => folder.folderName),
        postedToday: todays.filter((entry) => entry.state === "published").length,
        plannedToday: todays.length,
        nextPostAt: on.map((folder) => folder.nextPostAt).filter((value): value is string => Boolean(value)).sort()[0] ?? null,
        lastPostedAt: lastPost?.published_at ?? null,
        lastPostLink: lastPost ? describe(lastPost).link : null,
        postsThisWeek: postsThisWeek.get(account.id) ?? 0,
        audienceLabel: account.platform === "youtube" ? "subscribers" : "followers",
        growth: summarizeGrowth({ rows: statsRows.filter((row) => row.social_account_id === account.id), today: todayKey }),
      };
    });

    const recent = recentRows.map((row) => ({
      id: row.id, at: row.published_at ?? row.updated_at,
      state: row.status === "cancelled" ? "skipped" : row.status, ...describe(row),
    }));

    // Timer health.
    const run = runResult.error ? null : runResult.data as { started_at: string; finished_at: string | null; summary: Record<string, unknown>; error: string | null } | null;
    const tracking = !runResult.error;
    const minutesSinceRun = run ? Math.round((now.getTime() - new Date(run.started_at).getTime()) / 60000) : null;
    const anyOn = settings.some((setting) => setting.enabled);

    // Needs attention.
    const attention: Attention[] = [];
    if (tracking && anyOn && (minutesSinceRun === null || minutesSinceRun > TIMER_STALE_MINUTES)) {
      attention.push({
        level: "error",
        title: run ? `Auto-posting hasn't run since ${timeLabel(run.started_at)}` : "Auto-posting hasn't run yet",
        detail: "Supabase should call the app every 5 minutes. If this stays red, check that bgameworld_cron_secret in Supabase matches CRON_SECRET in Vercel.",
      });
    }
    const statsErrors = Array.isArray(run?.summary?.statsErrors) ? (run.summary.statsErrors as string[]) : [];
    if (statsErrors.length) attention.push({ level: "warning", title: "Couldn't update follower counts for some accounts", detail: statsErrors.join(" · ") });
    if (run?.error) attention.push({ level: "warning", title: "The last auto-posting run hit an error", detail: run.error });
    for (const account of accountRows) {
      if (!account.connected && account.folders.length) {
        attention.push({ level: "error", title: `Reconnect ${platformName(account.platform)}: ${account.name}`, detail: `It's set to post from ${account.folders.join(", ")}, but the account is disconnected.`, action: "social-accounts" });
      }
    }
    for (const folder of folders.filter((item) => item.enabled)) {
      const account = accountById.get(folder.accountId);
      const where = `${folder.folderName} → ${account ? `${platformName(account.platform)} ${account.account_name ?? ""}`.trim() : "account"}`;
      if (folder.exhausted) attention.push({ level: "warning", title: `${where}: folder used up`, detail: "Everything in this folder has been posted here. Add files and it resumes automatically.", action: "auto-pilot" });
      else if (folder.daysLeft !== null && folder.daysLeft <= LOW_CONTENT_DAYS) attention.push({ level: "warning", title: `${where}: about ${folder.daysLeft} day${folder.daysLeft === 1 ? "" : "s"} of content left`, detail: `${folder.remaining} item${folder.remaining === 1 ? "" : "s"} left at ${folder.dailyPosts} a day. Add files to keep it going.`, action: "auto-pilot" });
      if (folder.skippedFailures > 0) attention.push({ level: "warning", title: `${where}: ${folder.skippedFailures} item${folder.skippedFailures === 1 ? "" : "s"} skipped after 3 failed tries`, detail: folder.lastError ?? "Check the account connection and the files." });
    }
    for (const row of recentRows) {
      if (row.status === "uncertain") {
        const info = describe(row);
        const account = accountById.get(row.social_account_id);
        attention.push({ level: "warning", title: `Check ${account ? platformName(account.platform) : ""} ${account?.account_name ?? ""}: "${info.title}" may not have posted`.replace(/\s+/g, " "), detail: "The platform didn't confirm this post. Look at the account; it won't be retried automatically." });
      }
      if (row.status === "failed" && now.getTime() - new Date(row.updated_at).getTime() < 48 * 3600 * 1000) {
        const info = describe(row);
        const account = accountById.get(row.social_account_id);
        attention.push({ level: "error", title: `Post failed on ${account ? `${platformName(account.platform)} ${account.account_name ?? ""}`.trim() : "an account"}: "${info.title}"`, detail: row.last_error ?? "Unknown error. It will be retried in a later slot." });
      }
    }
    if (!anyOn) attention.push({ level: "info", title: "Auto-posting is off", detail: "Upload a folder and pick accounts on the Auto-Pilot page to start.", action: "auto-pilot" });

    const upcoming = today.filter((entry) => ["planned", "scheduled", "processing"].includes(entry.state) && new Date(entry.at).getTime() >= now.getTime() - 30 * 60000);
    const nextUp = upcoming[0] ?? null;

    return NextResponse.json({
      generatedAt: now.toISOString(),
      timezone: DISPLAY_TIMEZONE,
      kpis: {
        postedToday: todayCount.count ?? 0,
        postedLast7Days: weekCount.count ?? 0,
        leftToday: upcoming.length,
        nextPost: nextUp ? { at: nextUp.at, accountId: nextUp.accountId, folderName: nextUp.folderName } : null,
        accountsPosting: accountRows.filter((account) => account.folders.length && account.connected).length,
        accountsConnected: accountRows.filter((account) => account.connected).length,
        needsAttention: attention.filter((item) => item.level !== "info").length,
        audience: (() => {
          const tracked = accountRows.filter((account) => account.connected && account.growth.followers !== null);
          const sum = (field: "change1d" | "change7d") => {
            const values = tracked.map((account) => account.growth[field]).filter((value): value is number => value !== null);
            return values.length ? values.reduce((total, value) => total + value, 0) : null;
          };
          return { total: tracked.length ? tracked.reduce((total, account) => total + (account.growth.followers ?? 0), 0) : null, change1d: sum("change1d"), change7d: sum("change7d"), accounts: tracked.length };
        })(),
      },
      timer: {
        tracking,
        lastRunAt: run?.started_at ?? null,
        minutesSinceRun,
        healthy: tracking ? (!anyOn || (minutesSinceRun !== null && minutesSinceRun <= TIMER_STALE_MINUTES)) : null,
        lastSummary: run?.summary ?? null,
      },
      accounts: accountRows,
      folders,
      today,
      recent,
      attention,
    });
  } catch (error) {
    console.error("Dashboard overview failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load the dashboard." }, { status: 500 });
  }
}
