import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";
import { nextSlotAfter } from "@/lib/auto-pilot/posting-slot.mjs";
import { MAX_FAILED_ATTEMPTS } from "@/lib/auto-pilot/rotation-selection.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const SHARED_FOLDERS = ["Mr Bean", "Puzzle"];

type SettingRow = {
  id: string;
  category_id: string;
  social_account_id: string;
  daily_posts: number;
  posting_time: string;
  window_end_time: string;
  timezone: string;
  enabled: boolean;
  exhausted_at: string | null;
};

type StatusRow = {
  setting_id: string;
  total_items: number;
  posted: number;
  scheduled: number;
  next_scheduled_at: string | null;
  last_published_at: string | null;
  skipped_failures: number;
  needs_review: number;
  last_error: string | null;
};

function validTimezone(timezone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

async function authorizedUser() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { supabase, user: null };
  if (!(await userHasPermission(supabase, user.id, "manage_auto_pilot"))) {
    return { supabase, user: null, forbidden: true };
  }
  return { supabase, user };
}

export async function GET() {
  await connection();
  try {
    const { user, forbidden } = await authorizedUser();
    if (forbidden) return NextResponse.json({ error: "You do not have permission to manage Auto-Pilot." }, { status: 403 });
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });

    const admin = createAdminClient();
    const [folders, mediaFolders, accounts, settings, counts, statuses] = await Promise.all([
      admin.from("content_categories").select("id,name,user_id").or(`user_id.eq.${user.id},user_id.is.null`).order("name"),
      admin.from("media_folders").select("id").eq("user_id", user.id),
      admin.from("social_accounts").select("id,platform,account_name,is_connected").eq("user_id", user.id).eq("is_connected", true).in("platform", ["facebook", "instagram", "youtube"]).order("platform"),
      admin.from("folder_account_autopilot_settings").select("id,category_id,social_account_id,daily_posts,posting_time,window_end_time,timezone,enabled,exhausted_at").eq("user_id", user.id),
      admin.rpc("folder_media_counts", { p_user_id: user.id }),
      admin.rpc("folder_autopilot_status", { p_user_id: user.id, p_max_failed_attempts: MAX_FAILED_ATTEMPTS }),
    ]);
    for (const result of [folders, mediaFolders, accounts, settings, counts, statuses]) if (result.error) throw result.error;
    // Only library folders (media_folders) can receive uploads; older categories can't.
    const uploadable = new Set((mediaFolders.data ?? []).map((folder) => folder.id));

    const mediaCounts = new Map(((counts.data ?? []) as Array<{ category_id: string; videos: number; images: number }>)
      .map((row) => [row.category_id, { videos: row.videos, images: row.images }]));
    const statusById = new Map(((statuses.data ?? []) as StatusRow[]).map((row) => [row.setting_id, row]));
    const visibleFolders = (folders.data ?? []).filter((folder) => folder.user_id !== null || SHARED_FOLDERS.includes(folder.name));
    const now = new Date();

    return NextResponse.json({
      folders: visibleFolders.map((folder) => ({
        ...folder,
        uploadable: uploadable.has(folder.id),
        media: mediaCounts.get(folder.id) ?? { videos: 0, images: 0 },
      })),
      accounts: accounts.data ?? [],
      settings: ((settings.data ?? []) as SettingRow[]).map((setting) => {
        const status = statusById.get(setting.id);
        let nextPostAt: string | null = null;
        if (setting.enabled && !setting.exhausted_at) {
          const slot = nextSlotAfter({
            now, startTime: setting.posting_time, endTime: setting.window_end_time,
            count: setting.daily_posts, timezone: setting.timezone,
          });
          const candidates = [status?.next_scheduled_at, slot?.toISOString()].filter((value): value is string => Boolean(value));
          nextPostAt = candidates.sort()[0] ?? null;
        }
        return {
          ...setting,
          posting_time: setting.posting_time.slice(0, 5),
          window_end_time: setting.window_end_time.slice(0, 5),
          next_post_at: nextPostAt,
          status: {
            totalItems: status?.total_items ?? 0,
            posted: status?.posted ?? 0,
            scheduled: status?.scheduled ?? 0,
            lastPublishedAt: status?.last_published_at ?? null,
            skippedFailures: status?.skipped_failures ?? 0,
            needsReview: status?.needs_review ?? 0,
            lastError: status?.last_error ?? null,
          },
        };
      }),
      timezoneDefault: "Africa/Lagos",
    });
  } catch (error) {
    console.error("Folder Auto-Pilot settings load failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load folder Auto-Pilot settings." }, { status: 500 });
  }
}

/**
 * Saves one folder's auto-posting setup. Body:
 * { folderId, accounts: [{ socialAccountId, dailyPosts, startTime, endTime, timezone }] }
 * Listed accounts are switched on; the folder's other accounts are switched off.
 * Changed or switched-off accounts have their upcoming posts replanned.
 */
export async function PUT(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });

  try {
    const { user, forbidden } = await authorizedUser();
    if (forbidden) return NextResponse.json({ error: "You do not have permission to manage Auto-Pilot." }, { status: 403 });
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });

    const body = await request.json().catch(() => null);
    const folderId = body?.folderId;
    if (typeof folderId !== "string" || !UUID.test(folderId) || !Array.isArray(body?.accounts) || body.accounts.length > 50) {
      return NextResponse.json({ error: "Choose a folder and a valid list of accounts." }, { status: 400 });
    }

    const rows: Array<Omit<SettingRow, "id" | "exhausted_at">> = [];
    for (const item of body.accounts as Array<Record<string, unknown>>) {
      const socialAccountId = String(item.socialAccountId ?? "");
      const dailyPosts = Number(item.dailyPosts);
      const startTime = String(item.startTime ?? "");
      const endTime = String(item.endTime ?? "");
      const timezone = String(item.timezone ?? "Africa/Lagos");
      if (!UUID.test(socialAccountId)) return NextResponse.json({ error: "Choose valid connected accounts." }, { status: 400 });
      if (!Number.isInteger(dailyPosts) || dailyPosts < 1 || dailyPosts > 50) return NextResponse.json({ error: "Posts per day must be a whole number from 1 to 50." }, { status: 400 });
      if (!TIME.test(startTime) || !TIME.test(endTime)) return NextResponse.json({ error: "Enter valid start and end times." }, { status: 400 });
      if (dailyPosts > 1 ? endTime <= startTime : endTime < startTime) return NextResponse.json({ error: "The last post time must be later than the first post time." }, { status: 400 });
      if (!timezone.trim() || timezone.length > 80 || !validTimezone(timezone)) return NextResponse.json({ error: "Choose a valid timezone." }, { status: 400 });
      rows.push({
        category_id: folderId, social_account_id: socialAccountId, daily_posts: dailyPosts,
        posting_time: startTime, window_end_time: endTime, timezone, enabled: true,
      });
    }
    if (new Set(rows.map((row) => row.social_account_id)).size !== rows.length) {
      return NextResponse.json({ error: "Each account can only be listed once." }, { status: 400 });
    }

    const admin = createAdminClient();
    const [{ data: folder, error: folderError }, { data: current, error: currentError }] = await Promise.all([
      admin.from("content_categories").select("id,name,user_id").eq("id", folderId).or(`user_id.eq.${user.id},user_id.is.null`).maybeSingle(),
      admin.from("folder_account_autopilot_settings").select("id,category_id,social_account_id,daily_posts,posting_time,window_end_time,timezone,enabled,exhausted_at").eq("user_id", user.id).eq("category_id", folderId),
    ]);
    if (folderError) throw folderError;
    if (currentError) throw currentError;
    if (!folder || (folder.user_id === null && !SHARED_FOLDERS.includes(folder.name))) {
      return NextResponse.json({ error: "That folder was not found or can't be used for Auto-Pilot." }, { status: 404 });
    }

    if (rows.length) {
      const { data: accounts, error: accountError } = await admin.from("social_accounts")
        .select("id,platform").eq("user_id", user.id).eq("is_connected", true)
        .in("platform", ["facebook", "instagram", "youtube"])
        .in("id", rows.map((row) => row.social_account_id));
      if (accountError) throw accountError;
      if ((accounts ?? []).length !== rows.length) {
        return NextResponse.json({ error: "One or more selected accounts are no longer connected." }, { status: 400 });
      }
    }

    const existing = new Map(((current ?? []) as SettingRow[]).map((row) => [row.social_account_id, row]));
    const listed = new Set(rows.map((row) => row.social_account_id));
    const replan: string[] = [];
    for (const row of rows) {
      const before = existing.get(row.social_account_id);
      if (before && (!before.enabled || before.daily_posts !== row.daily_posts
        || before.posting_time.slice(0, 5) !== row.posting_time
        || before.window_end_time.slice(0, 5) !== row.window_end_time
        || before.timezone !== row.timezone)) {
        replan.push(row.social_account_id);
      }
    }
    const switchedOff = [...existing.values()].filter((row) => row.enabled && !listed.has(row.social_account_id));
    replan.push(...switchedOff.map((row) => row.social_account_id));

    if (rows.length) {
      const { error } = await admin.from("folder_account_autopilot_settings").upsert(
        rows.map((row) => ({ ...row, user_id: user.id })),
        { onConflict: "user_id,category_id,social_account_id" },
      );
      if (error) throw error;
    }
    if (switchedOff.length) {
      const { error } = await admin.from("folder_account_autopilot_settings")
        .update({ enabled: false }).in("id", switchedOff.map((row) => row.id));
      if (error) throw error;
    }
    for (const socialAccountId of replan) {
      const { error } = await admin.rpc("cancel_upcoming_folder_account_deliveries", {
        p_user_id: user.id, p_category_id: folderId, p_social_account_id: socialAccountId,
        p_reason: listed.has(socialAccountId) ? "settings_changed" : "switched_off",
      });
      if (error) throw error;
    }

    return NextResponse.json({ success: true, enabled: rows.length, switchedOff: switchedOff.length });
  } catch (error) {
    console.error("Folder Auto-Pilot settings save failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save folder Auto-Pilot settings." }, { status: 400 });
  }
}
