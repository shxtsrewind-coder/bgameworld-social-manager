import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";
import {
  getSharedMediaFileDetails,
  isSharedMediaFeatureEnabled,
  SHARED_MEDIA_BUCKET,
  SHARED_MEDIA_MAX_FILE_SIZE,
} from "@/lib/shared-media";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  await connection();

  if (!isSharedMediaFeatureEnabled()) {
    return NextResponse.json(
      { error: "The shared media library is not enabled yet." },
      { status: 503 }
    );
  }

  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  if (!origin || origin !== requestUrl.origin) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "Unsupported request format." }, { status: 415 });
  }

  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    }

    if (!(await userHasPermission(supabase, user.id, "upload_media"))) {
      return NextResponse.json({ error: "You do not have permission to register media." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const assetId = typeof body?.assetId === "string" ? body.assetId : "";
    const filename = typeof body?.filename === "string" ? body.filename : "";
    const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
    const folderId = typeof body?.folderId === "string" ? body.folderId : null;

    if (folderId) {
      if (!UUID_PATTERN.test(folderId)) return NextResponse.json({ error: "Invalid folder." }, { status: 400 });
      const { data: folder, error: folderError } = await supabase.from("media_folders").select("id").eq("id", folderId).eq("user_id", user.id).maybeSingle();
      if (folderError || !folder) return NextResponse.json({ error: "Selected folder was not found." }, { status: 404 });
    }

    if (!UUID_PATTERN.test(assetId)) {
      return NextResponse.json({ error: "A valid upload ID is required." }, { status: 400 });
    }

    const details = getSharedMediaFileDetails(filename);
    if (!details) {
      return NextResponse.json({ error: "This file type is not supported." }, { status: 400 });
    }

    const storagePath = `${user.id}/shared/${assetId}/${details.safeFilename}`;
    const admin = createAdminClient();

    // Verify the object exists in the private bucket before registering metadata.
    const { data: objectInfo, error: objectError } = await admin.storage
      .from(SHARED_MEDIA_BUCKET)
      .info(storagePath);

    if (objectError || !objectInfo) {
      return NextResponse.json({ error: "The uploaded file could not be found. Please finish the upload and try again." }, { status: 409 });
    }

    // Storage .info() response shapes can differ by Storage API version.
    // Read size and MIME from metadata first, then fall back to top-level fields.
    const info = objectInfo as unknown as Record<string, unknown>;
    const metadata = info.metadata && typeof info.metadata === "object"
      ? info.metadata as Record<string, unknown>
      : info;
    const rawSize = metadata.size ?? metadata.contentLength ?? info.size ?? info.contentLength;
    const actualSize = Number(rawSize);
    const rawMimeType = metadata.mimetype ?? metadata.contentType ?? info.mimetype ?? info.contentType;
    const actualMimeType = typeof rawMimeType === "string" ? rawMimeType : "";

    if (!Number.isSafeInteger(actualSize) || actualSize <= 0 || actualSize > SHARED_MEDIA_MAX_FILE_SIZE) {
      return NextResponse.json({ error: "The uploaded file exceeds the 50 MB limit or has invalid size metadata." }, { status: 400 });
    }

    if (actualMimeType.toLowerCase() !== details.mimeType) {
      return NextResponse.json({ error: "The uploaded file type does not match its filename." }, { status: 400 });
    }

    const { data: existing, error: existingError } = await admin
      .from("media_assets")
      .select("id, storage_path, media_type, mime_type, file_size_bytes, original_filename, title, folder_id")
      .eq("user_id", user.id)
      .eq("storage_bucket", SHARED_MEDIA_BUCKET)
      .eq("storage_path", storagePath)
      .maybeSingle();

    if (existingError) throw existingError;
    if (existing) {
      return NextResponse.json({ success: true, asset: existing, alreadyRegistered: true });
    }

    const { data: asset, error: insertError } = await admin
      .from("media_assets")
      .insert({
        id: assetId,
        user_id: user.id,
        category_id: null,
        folder_id: folderId,
        storage_bucket: SHARED_MEDIA_BUCKET,
        storage_path: storagePath,
        media_type: details.mediaType,
        mime_type: details.mimeType,
        file_size_bytes: actualSize,
        original_filename: details.safeFilename,
        title: title || details.safeFilename.replace(/\.[^/.]+$/, ""),
      })
      .select("id, storage_path, media_type, mime_type, file_size_bytes, original_filename, title, folder_id")
      .single();

    if (insertError) throw insertError;

    if (folderId) {
      const { data: links, error: linksError } = await admin
        .from("media_folder_accounts")
        .select("social_account_id")
        .eq("user_id", user.id)
        .eq("folder_id", folderId)
        .eq("enabled", true);
      if (linksError) throw linksError;
      if (links?.length) {
        const targets = links.map((link) => ({
          user_id: user.id,
          media_asset_id: asset.id,
          social_account_id: link.social_account_id,
          status: "draft",
        }));
        const { error: targetError } = await admin
          .from("media_asset_targets")
          .upsert(targets, { onConflict: "media_asset_id,social_account_id", ignoreDuplicates: true });
        if (targetError) throw targetError;
      }
    }

    return NextResponse.json({ success: true, asset });
  } catch (error) {
    console.error("Shared media upload completion failed:", error);
    return NextResponse.json({ error: "The file uploaded, but its library record could not be saved. Please retry registration." }, { status: 500 });
  }
}
