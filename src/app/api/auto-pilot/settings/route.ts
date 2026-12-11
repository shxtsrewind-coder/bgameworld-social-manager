import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";

export async function GET(request: Request) {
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

    const socialAccountId = new URL(request.url).searchParams.get("socialAccountId");
    if (!socialAccountId) {
      return NextResponse.json({ error: "Choose a Facebook Page first." }, { status: 400 });
    }

    const { data: account, error: accountError } = await supabase
      .from("social_accounts")
      .select("id")
      .eq("id", socialAccountId)
      .eq("user_id", user.id)
      .eq("platform", "facebook")
      .eq("is_connected", true)
      .maybeSingle();

    if (accountError || !account) {
      return NextResponse.json({ error: "That Facebook Page is not connected to this workspace." }, { status: 403 });
    }

    const { data: settings, error: settingsError } = await supabase
      .from("auto_pilot_settings")
      .select("enabled, timezone, posting_start_time, posting_end_time")
      .eq("user_id", user.id)
      .eq("social_account_id", socialAccountId)
      .maybeSingle();

    if (settingsError) throw settingsError;

    const { data: categorySettings, error: categorySettingsError } = await supabase
      .from("auto_pilot_category_settings")
      .select("category_id, posts_per_day, enabled")
      .eq("user_id", user.id)
      .eq("social_account_id", socialAccountId);

    if (categorySettingsError) throw categorySettingsError;

    const responseSettings = settings ?? {
      enabled: false,
      timezone: "Africa/Lagos",
      posting_start_time: "08:00:00",
      posting_end_time: "20:00:00",
    };

    return NextResponse.json({
      settings: responseSettings,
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
      socialAccountId,
      postingStartTime,
      postingEndTime,
      categorySettings,
    } = body as Record<string, unknown>;

    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

    if (
      typeof enabled !== "boolean" ||
      typeof socialAccountId !== "string" ||
      !socialAccountId ||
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
        p_social_account_id: socialAccountId,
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
