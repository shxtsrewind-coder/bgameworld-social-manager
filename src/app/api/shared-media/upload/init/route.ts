import { randomUUID } from "node:crypto";
import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";
import {
  getSharedMediaFileDetails,
  isSharedMediaFeatureEnabled,
  SHARED_MEDIA_BUCKET,
  SHARED_MEDIA_MAX_FILE_SIZE,
} from "@/lib/shared-media";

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
      return NextResponse.json({ error: "You do not have permission to upload media." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const filename = typeof body?.filename === "string" ? body.filename : "";
    const fileSize = Number(body?.fileSize);
    const details = getSharedMediaFileDetails(filename);

    if (!details) {
      return NextResponse.json({ error: "This file type is not supported." }, { status: 400 });
    }

    if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > SHARED_MEDIA_MAX_FILE_SIZE) {
      return NextResponse.json({ error: "Files must be between 1 byte and 50 MB." }, { status: 400 });
    }

    const assetId = randomUUID();
    const storagePath = `${user.id}/shared/${assetId}/${details.safeFilename}`;

    return NextResponse.json({
      assetId,
      bucket: SHARED_MEDIA_BUCKET,
      storagePath,
      filename: details.safeFilename,
      mimeType: details.mimeType,
      mediaType: details.mediaType,
      maxFileSizeBytes: SHARED_MEDIA_MAX_FILE_SIZE,
    });
  } catch (error) {
    console.error("Shared media upload initialization failed:", error);
    return NextResponse.json({ error: "Could not prepare this upload. Please try again." }, { status: 500 });
  }
}
