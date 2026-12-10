import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

export async function GET() {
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

    // Queue table access is intentionally restricted to service_role.
    // Always scope this privileged read to the authenticated user's ID.
    const admin = createAdminClient();
    const { data: queueRows, error: queueError } = await admin
      .from("publishing_queue")
      .select("id, content_id, scheduled_at, status, attempts, created_at")
      .eq("user_id", user.id)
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
      body.action !== "cancel"
    ) {
      return NextResponse.json({ error: "A valid queue item and action are required." }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("publishing_queue")
      .update({
        status: "cancelled",
        updated_at: new Date().toISOString(),
      })
      .eq("id", body.queueId)
      .eq("user_id", user.id)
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
  } catch (error) {
    console.error("Publishing queue cancellation error:", error);
    return NextResponse.json({ error: "Could not cancel this queue item." }, { status: 500 });
  }
}
