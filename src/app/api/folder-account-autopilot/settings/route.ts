import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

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
    const [{ data: folders, error: folderError }, { data: accounts, error: accountError }, { data: settings, error: settingsError }] = await Promise.all([
      admin.from("content_categories").select("id,name,user_id").or(`user_id.eq.${user.id},user_id.is.null`).order("name"),
      admin.from("social_accounts").select("id,platform,account_name,is_connected").eq("user_id", user.id).eq("is_connected", true).order("platform"),
      admin.from("folder_account_autopilot_settings").select("id,category_id,social_account_id,daily_videos,daily_images,posting_time,timezone,enabled").eq("user_id", user.id),
    ]);
    if (folderError) throw folderError;
    if (accountError) throw accountError;
    if (settingsError) throw settingsError;

    const folderIds = (folders ?? []).map((folder) => folder.id);
    const { data: media, error: mediaError } = folderIds.length
      ? await admin.from("content").select("category_id,media_type,status").eq("user_id", user.id).in("category_id", folderIds).in("status", ["draft", "ready", "published"]).not("media_path", "is", null)
      : { data: [], error: null };
    if (mediaError) throw mediaError;

    const mediaCounts = new Map<string, { videos: number; images: number }>();
    for (const item of media ?? []) {
      const count = mediaCounts.get(item.category_id) ?? { videos: 0, images: 0 };
      if (item.media_type === "video") count.videos++;
      if (item.media_type === "image") count.images++;
      mediaCounts.set(item.category_id, count);
    }

    return NextResponse.json({
      folders: (folders ?? []).map((folder) => ({ ...folder, media: mediaCounts.get(folder.id) ?? { videos: 0, images: 0 } })),
      accounts: accounts ?? [],
      settings: settings ?? [],
      timezoneDefault: "Africa/Lagos",
    });
  } catch (error) {
    console.error("Folder Auto-Pilot settings load failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load folder Auto-Pilot settings." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });

  try {
    const { user, forbidden } = await authorizedUser();
    if (forbidden) return NextResponse.json({ error: "You do not have permission to manage Auto-Pilot." }, { status: 403 });
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });

    const body = await request.json().catch(() => null);
    if (!body || !Array.isArray(body.settings) || body.settings.length > 100) {
      return NextResponse.json({ error: "Provide a valid folder/account settings list." }, { status: 400 });
    }

    const rows: Array<{ user_id: string; category_id: string; social_account_id: string; daily_videos: number; daily_images: number; posting_time: string; timezone: string; enabled: boolean }> = body.settings.map((item: Record<string, unknown>) => {
      const dailyVideos = Number(item.dailyVideos);
      const dailyImages = Number(item.dailyImages);
      const postingTime = String(item.postingTime ?? "");
      const timezone = String(item.timezone ?? "Africa/Lagos");
      if (!UUID.test(String(item.categoryId ?? "")) || !UUID.test(String(item.socialAccountId ?? ""))) throw new Error("Choose a valid folder and connected account.");
      if (!Number.isInteger(dailyVideos) || dailyVideos < 0 || dailyVideos > 50 || !Number.isInteger(dailyImages) || dailyImages < 0 || dailyImages > 50 || dailyVideos + dailyImages === 0) throw new Error("Each enabled account needs a daily video or image quota between 1 and 50.");
      if (!TIME.test(postingTime)) throw new Error("Enter a valid posting time.");
      if (!timezone.trim() || timezone.length > 80) throw new Error("Enter a valid timezone.");
      return {
        user_id: user!.id,
        category_id: String(item.categoryId),
        social_account_id: String(item.socialAccountId),
        daily_videos: dailyVideos,
        daily_images: dailyImages,
        posting_time: postingTime,
        timezone,
        enabled: item.enabled === true,
      };
    });

    const admin = createAdminClient();
    if (rows.length) {
      const accountIds = [...new Set(rows.map((row) => row.social_account_id))];
      const categoryIds = [...new Set(rows.map((row) => row.category_id))];
      const [{ data: accounts, error: accountError }, { data: folders, error: folderError }] = await Promise.all([
        admin.from("social_accounts").select("id,platform").eq("user_id", user.id).eq("is_connected", true).in("id", accountIds),
        admin.from("content_categories").select("id,name,user_id").in("id", categoryIds).or(`user_id.eq.${user.id},user_id.is.null`),
      ]);
      if (accountError) throw accountError;
      if (folderError) throw folderError;
      if ((accounts ?? []).length !== accountIds.length || (folders ?? []).length !== categoryIds.length) {
        return NextResponse.json({ error: "One or more selected folders or connected accounts are unavailable." }, { status: 400 });
      }
      const platformById = new Map((accounts ?? []).map((account) => [account.id, account.platform]));
      const folderById = new Map((folders ?? []).map((folder) => [folder.id, folder]));
      for (const row of rows) {
        const platform = platformById.get(row.social_account_id);
        const folder = folderById.get(row.category_id);
        if (platform === "youtube" && row.daily_images !== 0) return NextResponse.json({ error: "YouTube supports video quotas only. Set its image quota to zero." }, { status: 400 });
        if (folder?.user_id === null && !["Mr Bean", "Puzzle"].includes(folder.name)) return NextResponse.json({ error: "This shared folder is not enabled for Auto-Pilot." }, { status: 400 });
      }
      const { error } = await admin.from("folder_account_autopilot_settings").upsert(rows, { onConflict: "user_id,category_id,social_account_id" });
      if (error) throw error;
    }
    return NextResponse.json({ success: true, saved: rows.length, note: "Settings saved. Auto-Pilot remains off until each setting is explicitly enabled." });
  } catch (error) {
    console.error("Folder Auto-Pilot settings save failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save folder Auto-Pilot settings." }, { status: 400 });
  }
}
