import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";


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

    const body = await request.json();

    const { enabled, postingStartTime, postingEndTime, categorySettings } =
      body;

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

    const { data: categories, error: categoryError } = await supabase
      .from("content_categories")
      .select("id");

    if (categoryError) throw categoryError;

    const validCategoryIds = new Set(
      (categories ?? []).map((category) => category.id)
    );

    for (const item of categorySettings) {
      if (
        typeof item.categoryId !== "string" ||
        !validCategoryIds.has(item.categoryId) ||
        !Number.isInteger(item.postsPerDay) ||
        item.postsPerDay < 0 ||
        item.postsPerDay > 50 ||
        typeof item.enabled !== "boolean"
      ) {
        return NextResponse.json(
          { error: "One or more category settings are invalid." },
          { status: 400 }
        );
      }
    }

    const { error: settingsError } = await supabase
      .from("auto_pilot_settings")
      .upsert(
        {
          user_id: user.id,
          enabled,
          timezone: "Africa/Lagos",
          posting_start_time: postingStartTime,
          posting_end_time: postingEndTime,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      );

    if (settingsError) throw settingsError;

    const rows = categorySettings.map((item: {
      categoryId: string;
      postsPerDay: number;
      enabled: boolean;
    }) => ({
      user_id: user.id,
      category_id: item.categoryId,
      posts_per_day: item.postsPerDay,
      enabled: item.enabled,
      updated_at: new Date().toISOString(),
    }));

    if (rows.length > 0) {
      const { error: categorySettingsError } = await supabase
        .from("auto_pilot_category_settings")
        .upsert(rows, { onConflict: "user_id,category_id" });

      if (categorySettingsError) throw categorySettingsError;
    }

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
