import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";

export async function GET() {
  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "Please sign in again." },
        { status: 401 }
      );
    }

    const canManageAutoPilot = await userHasPermission(
      supabase,
      user.id,
      "manage_auto_pilot"
    );

    if (!canManageAutoPilot) {
      return NextResponse.json(
        { error: "You do not have permission to manage Auto-Pilot." },
        { status: 403 }
      );
    }

    const { data: categories, error: categoryError } = await supabase
      .from("content_categories")
      .select("id, name")
      .order("name");

    if (categoryError) throw categoryError;

    const { error: settingsInsertError } = await supabase
      .from("auto_pilot_settings")
      .upsert(
        { user_id: user.id },
        { onConflict: "user_id", ignoreDuplicates: true }
      );

    if (settingsInsertError) throw settingsInsertError;

    const { data: settings, error: settingsError } = await supabase
      .from("auto_pilot_settings")
      .select("enabled, timezone, posting_start_time, posting_end_time")
      .eq("user_id", user.id)
      .single();

    if (settingsError) throw settingsError;

    const { data: categorySettings, error: categorySettingsError } =
      await supabase
        .from("auto_pilot_category_settings")
        .select("category_id, posts_per_day, enabled")
        .eq("user_id", user.id);

    if (categorySettingsError) throw categorySettingsError;

    return NextResponse.json({
      settings,
      categories: categories ?? [],
      categorySettings: categorySettings ?? [],
    });
  } catch (error) {
    console.error("Auto-Pilot settings GET error:", error);

    return NextResponse.json(
      { error: "Could not load Auto-Pilot settings." },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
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
        { error: "Please sign in again." },
        { status: 401 }
      );
    }

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Request body must be valid JSON." },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Please check your Auto-Pilot settings." },
        { status: 400 }
      );
    }

    const {
      enabled,
      postingStartTime,
      postingEndTime,
      categorySettings,
    } = body as Record<string, unknown>;

    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

    if (
      typeof enabled !== "boolean" ||
      typeof postingStartTime !== "string" ||
      typeof postingEndTime !== "string" ||
      !timePattern.test(postingStartTime) ||
      !timePattern.test(postingEndTime) ||
      postingStartTime >= postingEndTime ||
      !Array.isArray(categorySettings)
    ) {
      return NextResponse.json(
        { error: "Please check your Auto-Pilot settings." },
        { status: 400 }
      );
    }

    const normalizedCategorySettings: Array<{
      category_id: string;
      posts_per_day: number;
      enabled: boolean;
    }> = [];

    const seenCategoryIds = new Set<string>();

    for (const item of categorySettings) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return NextResponse.json(
          { error: "One or more category settings are invalid." },
          { status: 400 }
        );
      }

      const category = item as Record<string, unknown>;

      if (
        typeof category.categoryId !== "string" ||
        seenCategoryIds.has(category.categoryId) ||
        !Number.isInteger(category.postsPerDay) ||
        (category.postsPerDay as number) < 0 ||
        (category.postsPerDay as number) > 50 ||
        typeof category.enabled !== "boolean"
      ) {
        return NextResponse.json(
          { error: "One or more category settings are invalid." },
          { status: 400 }
        );
      }

      seenCategoryIds.add(category.categoryId);
      normalizedCategorySettings.push({
        category_id: category.categoryId,
        posts_per_day: category.postsPerDay as number,
        enabled: category.enabled,
      });
    }

    const { error: saveError } = await supabase.rpc(
      "save_auto_pilot_settings",
      {
        p_enabled: enabled,
        p_posting_start_time: postingStartTime,
        p_posting_end_time: postingEndTime,
        p_category_settings: normalizedCategorySettings,
      }
    );

    if (saveError) throw saveError;

    return NextResponse.json({
      success: true,
      message: "Auto-Pilot settings saved.",
    });
  } catch (error) {
    console.error("Auto-Pilot settings PUT error:", error);

    return NextResponse.json(
      { error: "Could not save Auto-Pilot settings." },
      { status: 500 }
    );
  }
}
