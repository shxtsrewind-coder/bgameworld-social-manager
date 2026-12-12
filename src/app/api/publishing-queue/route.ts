import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

export async function GET(request: Request) {
  try {
    const authClient = await createClient();
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "Please sign in again." },
        { status: 401 },
        );
    }

    const canViewDashboard = await userHasPermission(
      authClient,
      user.id,
      "view_dashboard",
    );

    if (!canViewDashboard) {
      return NextResponse.json(
        { error: "You do not have permission to view this workspace." },
        { status: 403 },
      );
    }

    const socialAccountId = new URL(request.url).searchParams.get("socialAccountId");
    if (!socialAccountId) {
      return NextResponse.json({ error: "Choose a Facebook Page first." }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: account, error: accountError } = await admin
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
    const { data: queueRows, error: queueError } = await admin
      .from("publishing_queue")
      .select("id, content_id, scheduled_at, status, attempts, created_at")
      .eq("user_id", user.id)
      .eq("social_account_id", socialAccountId)
      .in("status", ["scheduled", "processing", "failed"])
      .order("scheduled_at", { ascending: true })
      .limit(100);

    if (queueError) {
      console.error("Publishing queue GET query failed:", queueError);
      return NextResponse.json(
        { error: "Could not load your publishing queue." },
        { status: 500 },
      );
    }

    const contentIds = [...new Set((queueRows ?? []).map((item) => item.content_id))];
    const contentById = new Map<string, { title: string; media_type: string }>();

    if (contentIds.length > 0) {
      const { data: contentRows, error: contentError } = await admin
        .from("content")
        .select("id, title, media_type")
        .eq("user_id", user.id)
        .eq("social_account_id", socialAccountId)
        .in("id", contentIds);

      if (contentError) {
        console.error("Publishing queue content lookup failed:", contentError);
        return NextResponse.json(
          { error: "Could not load your publishing queue." },
          { status: 500 },
        );
      }

      for (const item of contentRows ?? []) {
        contentById.set(item.id, {
          title: item.title,
          media_type: item.media_type,
        });
      }
    }

    return NextResponse.json({
      items: (queueRows ?? []).map((item) => ({
        id: item.id,
        contentId: item.content_id,
        title: contentById.get(item.content_id)?.title ?? "Content unavailable",
        mediaType: contentById.get(item.content_id)?.media_type ?? "unknown",
        scheduledAt: item.scheduled_at,
        status: item.status,
        attempts: item.attempts,
        createdAt: item.created_at,
      })),
    });
  } catch (error) {
    console.error("Publishing queue GET error:", error);
    return NextResponse.json(
      { error: "Could not load your publishing queue." },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);

  if (!origin || origin !== requestUrl.origin) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "Unsupported request format." }, { status: 415 });
  }

  try {
    const authClient = await createClient();
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    }

    const canManageContent = await userHasPermission(
      authClient,
      user.id,
      "manage_content",
    );

    if (!canManageContent) {
      return NextResponse.json({ error: "You do not have permission to manage content." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (
      !body ||
      typeof body !== "object" ||
      typeof body.queueId !== "string" ||
      typeof body.socialAccountId !== "string" ||
      !["cancel", "retry"].includes(body.action)
    ) {
      return NextResponse.json({ error: "A valid queue item and action are required." }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: selectedAccount } = await admin
      .from("social_accounts")
      .select("id")
      .eq("id", body.socialAccountId)
      .eq("user_id", user.id)
      .eq("platform", "facebook")
      .eq("is_connected", true)
      .maybeSingle();

    if (!selectedAccount) {
      return NextResponse.json({ error: "That Facebook Page is not connected to this workspace." }, { status: 403 });
    }

    if (body.action === "cancel") {
      const { data, error } = await admin
        .from("publishing_queue")
        .update({
          status: "cancelled",
          updated_at: new Date().toISOString(),
        })
        .eq("id", body.queueId)
        .eq("user_id", user.id)
        .eq("social_account_id", body.socialAccountId)
        .in("status", ["scheduled", "failed"])
        .select("id")
        .maybeSingle();

      if (error) {
        console.error("Publishing queue cancellation failed:", error);
        return NextResponse.json({ error: "Could not cancel this queue item." }, { status: 500 });
      }

      if (!data) {
        return NextResponse.json(
          { error: "This item is already processing, published, cancelled, or unavailable." },
          { status: 409 },
        );
      }

      return NextResponse.json({ success: true, message: "Queue item cancelled." });
    }

    const canPublish = await userHasPermission(
      authClient,
      user.id,
      "publish_content",
    );

    if (!canPublish) {
      return NextResponse.json({ error: "You do not have permission to retry publishing." }, { status: 403 });
    }

    const { data: queueItem, error: queueLookupError } = await admin
      .from("publishing_queue")
      .select("id, content_id, social_account_id, attempts")
      .eq("id", body.queueId)
      .eq("user_id", user.id)
      .eq("social_account_id", body.socialAccountId)
      .eq("status", "failed")
      .maybeSingle();

    if (queueLookupError) {
      console.error("Publishing queue retry lookup failed:", queueLookupError);
      return NextResponse.json({ error: "Could not verify this queue item." }, { status: 500 });
    }

    if (!queueItem) {
      return NextResponse.json({ error: "Only your failed queue items can be retried." }, { status: 409 });
    }

    if (queueItem.attempts >= 4) {
      return NextResponse.json({ error: "This item has reached its automatic retry limit. Contact an administrator for manual review." }, { status: 409 });
    }

    const { data: autoPilotSettings, error: settingsError } = await admin
      .from("auto_pilot_settings")
      .select("enabled")
      .eq("user_id", user.id)
      .eq("social_account_id", body.socialAccountId)
      .maybeSingle();

    if (settingsError) {
      console.error("Publishing queue retry settings lookup failed:", settingsError);
      return NextResponse.json({ error: "Could not verify Auto-Pilot settings." }, { status: 500 });
    }

    if (autoPilotSettings?.enabled !== true) {
      return NextResponse.json({ error: "Turn on Auto-Pilot before retrying a scheduled queue item." }, { status: 409 });
    }

    const { data: lock, error: lockError } = await admin
      .from("facebook_publishing_locks")
      .select("state")
      .eq("user_id", user.id)
      .eq("content_id", queueItem.content_id)
      .maybeSingle();

    if (lockError) {
      console.error("Publishing lock verification failed:", lockError);
      return NextResponse.json({ error: "Could not verify whether this post is safe to retry." }, { status: 500 });
    }

    if (lock) {
      return NextResponse.json(
        { error: lock.state === "uncertain"
          ? "Facebook's result is uncertain. Check the Page manually; this item cannot be retried safely."
          : "This post still has an active publishing lock and cannot be retried yet." },
        { status: 409 },
      );
    }

    const { data: content, error: contentError } = await admin
      .from("content")
      .select("id, status")
      .eq("id", queueItem.content_id)
      .eq("user_id", user.id)
      .eq("social_account_id", body.socialAccountId)
      .maybeSingle();

    if (contentError) {
      console.error("Publishing retry content lookup failed:", contentError);
      return NextResponse.json({ error: "Could not verify the content for this retry." }, { status: 500 });
    }

    if (!content || content.status !== "draft") {
      return NextResponse.json({ error: "Only unpublished draft content can be retried." }, { status: 409 });
    }

    const { data: retried, error: retryError } = await admin
      .from("publishing_queue")
      .update({
        status: "scheduled",
        scheduled_at: new Date().toISOString(),
        last_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", queueItem.id)
      .eq("user_id", user.id)
      .eq("social_account_id", body.socialAccountId)
      .eq("status", "failed")
      .select("id")
      .maybeSingle();

    if (retryError) {
      console.error("Publishing queue retry update failed:", retryError);
      return NextResponse.json({ error: "Could not retry this queue item." }, { status: 500 });
    }

    if (!retried) {
      return NextResponse.json({ error: "This item changed before it could be retried. Refresh and try again." }, { status: 409 });
    }

    return NextResponse.json({ success: true, message: "Queue item safely scheduled for retry." });
  } catch (error) {
    console.error("Publishing queue action error:", error);
    return NextResponse.json({ error: "Could not complete this publishing queue action." }, { status: 500 });
  }
}
