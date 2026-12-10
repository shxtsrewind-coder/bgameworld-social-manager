
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";
import { generateCaption } from "@/lib/ai/generate-caption";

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
        { success: false, error: "You must be logged in." },
        { status: 401 },
      );
    }

    const canGenerateCaptions = await userHasPermission(
      supabase,
      user.id,
      "generate_captions"
    );

    if (!canGenerateCaptions) {
      return NextResponse.json(
        { success: false, error: "You do not have permission to generate captions." },
        { status: 403 },
      );
    }

    const body = await request.json().catch(() => null);
    const contentId = body?.contentId;

    if (typeof contentId !== "string" || !contentId.trim()) {
      return NextResponse.json(
        { success: false, error: "A valid contentId is required." },
        { status: 400 },
      );
    }

    const caption = await generateCaption({
      supabase,
      userId: user.id,
      contentId,
    });

    return NextResponse.json({
      success: true,
      caption,
    });
  } catch (error) {
    console.error("Caption generation error:", error);

    return NextResponse.json(
      {
        success: false,
        error: "Caption generation failed. Please try again.",
      },
      { status: 500 },
    );
  }
}