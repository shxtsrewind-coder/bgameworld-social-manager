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

    const admin = createAdminClient();
    const [
      { data: storedAssets, error: assetsError },
      { data: legacyContent, error: legacyError },
      { data: categories, error: categoriesError },
    ] = await Promise.all([
      admin.from("media_assets")
        .select("id,original_filename,title,media_type,mime_type,file_size_bytes,folder_id,created_at,storage_bucket,storage_path")
        .eq("user_id", user.id).eq("storage_bucket", SHARED_MEDIA_BUCKET)
        .order("created_at", { ascending: false }),
      admin.from("content")
        .select("id,category_id,title,source_filename,media_type,media_path,status,created_at,media_asset_id")
        .eq("user_id", user.id).is("media_asset_id", null).not("media_path", "is", null)
        .in("status", ["draft", "ready", "published"])
        .order("created_at", { ascending: false }),
      admin.from("content_categories")
        .select("id,name,user_id")
        .or(`user_id.eq.${user.id},user_id.is.null`),
    ]);
    if (assetsError) throw assetsError;
    if (legacyError) throw legacyError;
    if (categoriesError) throw categoriesError;

    const categoryNames = new Map((categories ?? []).map((category) => [category.id, category.name]));
    const modern = await Promise.all((storedAssets ?? []).map(async (asset) => {
      const { data: signed } = await admin.storage.from(asset.storage_bucket).createSignedUrl(asset.storage_path, 60 * 30);
      return {
        ...asset,
        source: "shared" as const,
        folderName: asset.folder_id ? null : "Unorganized",
        previewUrl: signed?.signedUrl ?? null,
      };
    }));

    const legacy = await Promise.all((legacyContent ?? []).map(async (item) => {
      const rawPath = item.media_path;
      const isUrl = /^https?:\/\//i.test(rawPath);
      let previewUrl: string | null = isUrl ? rawPath : null;
      if (!isUrl && rawPath) {
        const { data: signed } = await admin.storage.from(SHARED_MEDIA_BUCKET).createSignedUrl(rawPath, 60 * 30);
        previewUrl = signed?.signedUrl ?? null;
      }
      return {
        id: `legacy:${item.id}`,
        original_filename: item.source_filename || item.title || "Untitled media",
        title: item.title,
        media_type: item.media_type,
        mime_type: "",
        file_size_bytes: 0,
        folder_id: item.category_id,
        folderName: categoryNames.get(item.category_id) || "Uncategorized",
        created_at: item.created_at,
        storage_bucket: SHARED_MEDIA_BUCKET,
        storage_path: rawPath,
        previewUrl,
        source: "legacy" as const,
        legacyStatus: item.status,
      };
    }));

    return NextResponse.json({ assets: [...modern, ...legacy] });
  } catch (error) {
    console.error("Unified media listing failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load the unified media library." }, { status: 500 });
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
      return NextResponse.json({ error: "Choose a folder and at least one existing shared-library file." }, { status: 400 });
    }
    const admin = createAdminClient();
    const { data: folder, error: folderError } = await admin.from("media_folders")
      .select("id").eq("id", folderId).eq("user_id", user.id).maybeSingle();
    if (folderError) throw folderError;
    if (!folder) return NextResponse.json({ error: "Selected folder was not found." }, { status: 404 });
    const { data: assets, error: assetsError } = await admin.from("media_assets").select("id")
      .eq("user_id", user.id).eq("storage_bucket", SHARED_MEDIA_BUCKET).in("id", assetIds);
    if (assetsError) throw assetsError;
    if ((assets ?? []).length !== new Set(assetIds).size) return NextResponse.json({ error: "One or more selected files are not in your shared library." }, { status: 400 });

    const { error: updateError } = await admin.from("media_assets").update({ folder_id: folderId })
      .eq("user_id", user.id).eq("storage_bucket", SHARED_MEDIA_BUCKET).in("id", assetIds);
    if (updateError) throw updateError;
    return NextResponse.json({ success: true, movedCount: assetIds.length });
  } catch (error) {
    console.error("Existing media organization failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not organize media." }, { status: 500 });
  }
}
