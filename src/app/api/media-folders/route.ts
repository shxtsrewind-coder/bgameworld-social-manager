import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function auth() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  return { supabase, user: error ? null : user };
}

export async function GET() {
  await connection();
  try {
    const { supabase, user } = await auth();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "upload_media"))) return NextResponse.json({ error: "You do not have permission to manage folders." }, { status: 403 });
    const admin = createAdminClient();
    const [{ data: folders, error: folderError }, { data: legacyFolders, error: legacyFolderError }, { data: accounts, error: accountError }, { data: assignments, error: assignmentError }] = await Promise.all([
      admin.from("media_folders").select("id,parent_id,name,created_at").eq("user_id", user.id).order("name"),
      admin.from("content_categories").select("id,name,user_id,created_at").or(`user_id.eq.${user.id},user_id.is.null`).order("name"),
      admin.from("social_accounts").select("id,platform,account_name,is_connected").eq("user_id", user.id).eq("is_connected", true).in("platform", ["facebook","instagram","youtube"]).order("platform"),
      admin.from("folder_account_autopilot_settings").select("id,category_id,social_account_id,enabled,daily_videos,daily_images,posting_time,timezone").eq("user_id", user.id),
    ]);
    if (folderError) throw folderError;
    if (legacyFolderError) throw legacyFolderError;
    if (accountError) throw accountError;
    if (assignmentError) throw assignmentError;
    const combinedFolders = (legacyFolders ?? []).map((item) => ({ id: item.id, parent_id: null, name: item.name, created_at: item.created_at, source: "category" }));
    const seen = new Set(combinedFolders.map((item) => item.id));
    for (const item of folders ?? []) if (!seen.has(item.id)) combinedFolders.push({ ...item, source: "shared" });
    return NextResponse.json({ folders: combinedFolders, accounts: accounts ?? [], assignments: (assignments ?? []).map((item) => ({ ...item, folder_id: item.category_id })) });
  } catch (error) {
    console.error("Folder listing failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load folders and connected accounts." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  try {
    const { supabase, user } = await auth();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "upload_media"))) return NextResponse.json({ error: "You do not have permission to create folders." }, { status: 403 });
    const body = await request.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.trim().slice(0,120) : "";
    const parentId = body?.parentId == null ? null : body.parentId;
    if (!name || (parentId !== null && (typeof parentId !== "string" || !UUID.test(parentId)))) return NextResponse.json({ error: "Enter a valid folder name and parent folder." }, { status: 400 });
    const admin = createAdminClient();
    if (parentId) {
      const { data: parent, error } = await admin.from("media_folders").select("id").eq("id", parentId).eq("user_id", user.id).maybeSingle();
      if (error || !parent) return NextResponse.json({ error: "Parent folder was not found." }, { status: 404 });
    }
    const { data: folder, error } = await admin.from("media_folders").insert({ user_id: user.id, parent_id: parentId, name }).select("id,parent_id,name,created_at").single();
    if (error) {
      if (error.code === "23505") return NextResponse.json({ error: "A folder with that name already exists here." }, { status: 409 });
      throw error;
    }
    return NextResponse.json({ success: true, folder }, { status: 201 });
  } catch (error) {
    console.error("Folder creation failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not create the folder." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  try {
    const { supabase, user } = await auth();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "manage_auto_pilot"))) return NextResponse.json({ error: "You do not have permission to assign publishing accounts." }, { status: 403 });
    const body = await request.json().catch(() => null);
    const folderId = body?.folderId, accountIds = body?.accountIds;
    if (typeof folderId !== "string" || !UUID.test(folderId) || !Array.isArray(accountIds) || accountIds.some((id: unknown) => typeof id !== "string" || !UUID.test(id)) || new Set(accountIds).size !== accountIds.length) return NextResponse.json({ error: "Choose a folder and valid connected accounts." }, { status: 400 });
    const admin = createAdminClient();
    const [{ data: folder, error: folderError }, { data: category, error: categoryError }] = await Promise.all([
      admin.from("media_folders").select("id").eq("id", folderId).eq("user_id", user.id).maybeSingle(),
      admin.from("content_categories").select("id,name,user_id").eq("id", folderId).or(`user_id.eq.${user.id},user_id.is.null`).maybeSingle(),
    ]);
    if (folderError) throw folderError;
    if (categoryError) throw categoryError;
    const folderExists = Boolean(folder || (category && (category.user_id === user.id || ["Mr Bean", "Puzzle"].includes(category.name))));
    if (!folderExists) return NextResponse.json({ error: "Folder was not found." }, { status: 404 });
    let validAccounts: Array<{ id: string; platform: string }> = [];
    if (accountIds.length) {
      const { data, error } = await admin.from("social_accounts").select("id,platform").eq("user_id", user.id).eq("is_connected", true).in("platform", ["facebook","instagram","youtube"]).in("id", accountIds);
      if (error) throw error;
      validAccounts = data ?? [];
      if (validAccounts.length !== accountIds.length) return NextResponse.json({ error: "One or more selected accounts are not connected to this workspace." }, { status: 400 });
    }
    const { data: currentSettings, error: currentError } = await admin.from("folder_account_autopilot_settings")
      .select("id,social_account_id,daily_videos,daily_images,posting_time,timezone,enabled")
      .eq("user_id", user.id).eq("category_id", folderId);
    if (currentError) throw currentError;
    const selected = new Set(accountIds as string[]);
    const deselectedIds = (currentSettings ?? []).filter((item) => !selected.has(item.social_account_id)).map((item) => item.id);
    if (deselectedIds.length) {
      const { error } = await admin.from("folder_account_autopilot_settings").update({ enabled: false }).in("id", deselectedIds);
      if (error) throw error;
    }
    if (accountIds.length) {
      const existingByAccount = new Map((currentSettings ?? []).map((item) => [item.social_account_id, item]));
      const rows = accountIds.map((social_account_id: string) => {
        const previous = existingByAccount.get(social_account_id);
        const platform = (validAccounts ?? []).find((account) => account.id === social_account_id);
        return {
          user_id: user.id,
          category_id: folderId,
          social_account_id,
          daily_videos: previous?.daily_videos ?? 3,
          daily_images: platform?.platform === "youtube" ? 0 : (previous?.daily_images ?? 2),
          posting_time: previous?.posting_time ?? "08:00",
          timezone: previous?.timezone ?? "Africa/Lagos",
          enabled: previous?.enabled ?? false,
        };
      });
      const { error } = await admin.from("folder_account_autopilot_settings")
        .upsert(rows, { onConflict: "user_id,category_id,social_account_id" });
      if (error) throw error;
    }
    return NextResponse.json({ success: true, assignedAccountIds: accountIds, note: "Accounts linked. Review each account's quota and enable Auto-Pilot in the Auto-Pilot page." });
  } catch (error) {
    console.error("Folder account assignment failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save folder account assignments." }, { status: 500 });
  }
}
