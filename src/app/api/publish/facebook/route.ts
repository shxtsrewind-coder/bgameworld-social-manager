
import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";
import {
  FacebookPublishError,
  publishFacebookContent,
} from "@/lib/facebook/publish-content";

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

    if (content.media_type !== "image") {
      return NextResponse.json(
        { error: "This endpoint only accepts image posts." },
        { status: 400 }
      );
    }

    const result = await publishFacebookContent({
      supabase,
      userId: user.id,
      contentId,
      socialAccountId,
    });

    return NextResponse.json({
      success: true,
      message: "Your image was published to the selected Facebook Page.",
      facebookPostId: result.postId,
    });
  } catch (error) {
    console.error("Facebook image publishing error:", error);

    if (error instanceof FacebookPublishError) {
      return NextResponse.json(
        {
          error: error.uncertain
            ? "Facebook may have received this post. Check the Page before retrying."
            : error.retryable
              ? "Facebook could not complete the request. Please try again."
              : "Facebook rejected the post. Check the content and Page connection.",
          uncertain: error.uncertain,
          retryable: error.retryable,
        },
        {
          status: error.uncertain ? 502 : error.retryable ? 503 : 400,
        }
      );
    }

    return NextResponse.json(
      { error: "An unexpected error occurred while publishing." },
      { status: 500 }
    );
  }
}