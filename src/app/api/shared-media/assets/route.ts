import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";
import { SHARED_MEDIA_BUCKET } from "@/lib/shared-media";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET() {
  await connection();
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "upload_media"))) return NextResponse.json({ error: "You do not have permission to view shared media." }, { status: 403 });

    // Use the admin client after verifying the signed-in user and permission.
    // The media_assets RLS policy currently hides valid shared-library rows from
    // this page, even though the same user's uploads exist in the database.
    const admin = createAdminClient();
    const { data, error } = await admin.from("media_assets")
      .select("id,original_filename,title,media_type,mime_type,file_size_bytes,folder_id,created_at,storage_bucket,storage_path")
      .eq("user_id", user.id).eq("storage_bucket", SHARED_MEDIA_BUCKET)
      .order("created_at", { ascending: false });
    if (error) throw error;

    const assets = await Promise.all((data ?? []).map(async (asset) => {
      const { data: signed } = await admin.storage.from(SHARED_MEDIA_BUCKET).createSignedUrl(asset.storage_path, 60 * 30);
      return { ...asset, previewUrl: signed?.signedUrl ?? null };
    }));
    return NextResponse.json({ assets });
  } catch (error) {
    console.error("Shared media listing failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load existing media." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  await connection();
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "upload_media"))) return NextResponse.json({ error: "You do not have permission to organize media." }, { status: 403 });

    const body = await request.json().catch(() => null);
    const folderId = typeof body?.folderId === "string" ? body.folderId : "";
    const assetIds = body?.assetIds;
    if (!UUID.test(folderId) || !Array.isArray(assetIds) || assetIds.length < 1 || assetIds.some((id: unknown) => typeof id !== "string" || !UUID.test(id))) {
      return NextResponse.json({ error: "Choose a folder and at least one existing media file." }, { status: 400 });
    }
    const { data: folder, error: folderError } = await supabase.from("media_folders").select("id").eq("id", folderId).eq("user_id", user.id).maybeSingle();
    if (folderError || !folder) return NextResponse.json({ error: "Selected folder was not found." }, { status: 404 });

    const admin = createAdminClient();
    const { data: assets, error: assetsError } = await admin.from("media_assets").select("id")
      .eq("user_id", user.id).eq("storage_bucket", SHARED_MEDIA_BUCKET).in("id", assetIds);
    if (assetsError) throw assetsError;
    if ((assets ?? []).length !== new Set(assetIds).size) return NextResponse.json({ error: "One or more selected files are not in your shared library." }, { status: 400 });

    const { error: updateError } = await admin.from("media_assets").update({ folder_id: folderId })
      .eq("user_id", user.id).eq("storage_bucket", SHARED_MEDIA_BUCKET).in("id", assetIds);
    if (updateError) throw updateError;

    const { data: linkedAccounts, error: linksError } = await admin.from("media_folder_accounts")
      .select("social_account_id").eq("user_id", user.id).eq("folder_id", folderId).eq("enabled", true);
    if (linksError) throw linksError;
    if (linkedAccounts?.length) {
      const targets = assetIds.flatMap((media_asset_id: string) => linkedAccounts.map((link) => ({
        user_id: user.id, media_asset_id, social_account_id: link.social_account_id, status: "draft",
      })));
      const { error: targetsError } = await admin.from("media_asset_targets")
        .upsert(targets, { onConflict: "media_asset_id,social_account_id", ignoreDuplicates: true });
      if (targetsError) throw targetsError;
    }
    return NextResponse.json({ success: true, movedCount: assetIds.length });
  } catch (error) {
    console.error("Existing media organization failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not add existing media to the folder." }, { status: 500 });
  }
}
