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
    const [{ data: folders, error: folderError }, { data: accounts, error: accountError }, { data: assignments, error: assignmentError }] = await Promise.all([
      admin.from("media_folders").select("id,parent_id,name,created_at").eq("user_id", user.id).order("name"),
      admin.from("social_accounts").select("id,platform,account_name,is_connected").eq("user_id", user.id).eq("is_connected", true).in("platform", ["facebook","instagram","youtube"]).order("platform"),
      admin.from("media_folder_accounts").select("id,folder_id,social_account_id,enabled").eq("user_id", user.id),
    ]);
    if (folderError) throw folderError;
    if (accountError) throw accountError;
    if (assignmentError) throw assignmentError;
    return NextResponse.json({ folders: folders ?? [], accounts: accounts ?? [], assignments: assignments ?? [] });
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
    const { data: folder, error: folderError } = await admin.from("media_folders").select("id").eq("id", folderId).eq("user_id", user.id).maybeSingle();
    if (folderError || !folder) return NextResponse.json({ error: "Folder was not found." }, { status: 404 });
    if (accountIds.length) {
      const { data: validAccounts, error } = await admin.from("social_accounts").select("id").eq("user_id", user.id).eq("is_connected", true).in("platform", ["facebook","instagram","youtube"]).in("id", accountIds);
      if (error) throw error;
      if ((validAccounts ?? []).length !== accountIds.length) return NextResponse.json({ error: "One or more selected accounts are not connected to this workspace." }, { status: 400 });
    }
    const { error: deleteError } = await admin.from("media_folder_accounts").delete().eq("user_id", user.id).eq("folder_id", folderId);
    if (deleteError) throw deleteError;
    if (accountIds.length) {
      const { error } = await admin.from("media_folder_accounts").insert(accountIds.map((social_account_id: string) => ({ user_id: user.id, folder_id: folderId, social_account_id, enabled: true })));
      if (error) throw error;
    }
    if (accountIds.length) {
      const { data: assets, error } = await admin.from("media_assets").select("id").eq("user_id", user.id).eq("folder_id", folderId);
      if (error) throw error;
      if (assets?.length) {
        const targets = assets.flatMap((asset) => accountIds.map((social_account_id: string) => ({ user_id: user.id, media_asset_id: asset.id, social_account_id, status: "draft" })));
        const { error: targetError } = await admin.from("media_asset_targets").upsert(targets, { onConflict: "media_asset_id,social_account_id", ignoreDuplicates: true });
        if (targetError) throw targetError;
      }
    }
    return NextResponse.json({ success: true, assignedAccountIds: accountIds });
  } catch (error) {
    console.error("Folder account assignment failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save folder account assignments." }, { status: 500 });
  }
}
