
import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";
import {
  FacebookPublishError,
  publishFacebookContent,
} from "@/lib/facebook/publish-content";

export const maxDuration = 60;

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);

  if (!origin || origin !== requestUrl.origin) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403 }
    );
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json(
      { error: "Unsupported request format." },
      { status: 415 }
    );
  }

  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "Please sign in before publishing." },
        { status: 401 }
      );
    }

    const canPublish = await userHasPermission(
      supabase,
      user.id,
      "publish_content"
    );

    if (!canPublish) {
      return NextResponse.json(
        { error: "You do not have permission to publish content." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    const contentId = body?.contentId;
    const socialAccountId = body?.socialAccountId;

    if (typeof contentId !== "string" || !contentId.trim() || typeof socialAccountId !== "string" || !socialAccountId) {
      return NextResponse.json(
        { error: "A valid content ID is required." },
        { status: 400 }
      );
    }

    const suppliedCaption =
      typeof body.caption === "string" ? body.caption.trim() : "";

    const { data: content, error: contentError } = await supabase
      .from("content")
      .select("id, media_type")
      .eq("id", contentId)
      .eq("user_id", user.id)
      .eq("social_account_id", socialAccountId)
      .single();

    if (contentError || !content) {
      return NextResponse.json(
        { error: "Could not find this content in your library." },
        { status: 404 }
      );
    }

    if (content.media_type !== "video") {
      return NextResponse.json(
        { error: "Please select a video from your Media Library." },
        { status: 400 }
      );
    }

    const result = await publishFacebookContent({
      supabase,
      userId: user.id,
      contentId,
      socialAccountId,
      ...(suppliedCaption ? { caption: suppliedCaption } : {}),
    });

    return NextResponse.json({
      success: true,
      message: "Your video was sent to the selected Facebook Page.",
      facebookVideoId: result.postId,
    });
  } catch (error) {
    console.error("Facebook video publishing error:", error);

    if (error instanceof FacebookPublishError) {
      return NextResponse.json(
        {
          error: error.uncertain
            ? "Facebook may have received this video. Check the Page before retrying."
            : error.retryable
              ? "Facebook could not complete the request. Please try again."
              : "Facebook rejected the video. Check the content and Page connection.",
          uncertain: error.uncertain,
          retryable: error.retryable,
        },
        {
          status: error.uncertain ? 502 : error.retryable ? 503 : 400,
        }
      );
    }

    return NextResponse.json(
      { error: "An unexpected error occurred while publishing the video." },
      { status: 500 }
    );
  }
}