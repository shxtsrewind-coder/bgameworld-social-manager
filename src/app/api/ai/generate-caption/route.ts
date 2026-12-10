
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { generateCaption } from "@/lib/ai/generate-caption";

export const maxDuration = 60;

export async function POST(request: Request) {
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
        error:
          error instanceof Error
            ? error.message
            : "Caption generation failed.",
      },
      { status: 500 },
    );
  }
}