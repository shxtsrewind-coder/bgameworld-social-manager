import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function getUser() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  return { supabase, user: error ? null : user };
}

export async function GET() {
  await connection();
  try {
    const { supabase, user } = await getUser();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "manage_auto_pilot"))) {
      return NextResponse.json({ error: "You do not have permission to review publishing deliveries." }, { status: 403 });
    }

    const admin = createAdminClient();
    const { data: deliveries, error } = await admin
      .from("content_platform_deliveries")
      .select("id,content_id,social_account_id,caption,title,description,status,scheduled_at,created_at")
      .eq("user_id", user.id)
      .in("status", ["draft", "ready", "scheduled", "failed", "uncertain"])
      .order("scheduled_at", { ascending: true })
      .limit(200);

    if (error) throw error;
    const contentIds = [...new Set((deliveries ?? []).map((row) => row.content_id))];
    const accountIds = [...new Set((deliveries ?? []).map((row) => row.social_account_id))];

    const [{ data: content, error: contentError }, { data: accounts, error: accountError }] = await Promise.all([
      contentIds.length
        ? admin.from("content").select("id,title,media_type,source_filename,category_id").eq("user_id", user.id).in("id", contentIds)
        : Promise.resolve({ data: [], error: null }),
      accountIds.length
        ? admin.from("social_accounts").select("id,platform,account_name,is_connected").eq("user_id", user.id).in("id", accountIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (contentError) throw contentError;
    if (accountError) throw accountError;

    const contentMap = new Map((content ?? []).map((row) => [row.id, row]));
    const accountMap = new Map((accounts ?? []).map((row) => [row.id, row]));
    return NextResponse.json({
      deliveries: (deliveries ?? []).map((row) => ({
        ...row,
        content: contentMap.get(row.content_id) ?? null,
        account: accountMap.get(row.social_account_id) ?? null,
      })),
    });
  } catch (error) {
    console.error("Delivery review listing failed:", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Could not load delivery drafts. The database draft migration may not be installed yet.",
    }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  try {
    const { supabase, user } = await getUser();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "manage_auto_pilot"))) {
      return NextResponse.json({ error: "You do not have permission to approve deliveries." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const ids = Array.isArray(body?.deliveryIds) ? body.deliveryIds : [];
    if (!ids.length || ids.length > 100 || ids.some((id: unknown) => typeof id !== "string" || !UUID.test(id))) {
      return NextResponse.json({ error: "Select one or more valid delivery drafts." }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data, error } = await admin
      .from("content_platform_deliveries")
      .update({ status: "ready", updated_at: new Date().toISOString() })
      .eq("user_id", user.id)
      .eq("status", "draft")
      .in("id", ids)
      .select("id");

    if (error) throw error;
    return NextResponse.json({ success: true, approvedCount: data?.length ?? 0 });
  } catch (error) {
    console.error("Delivery approval failed:", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Could not approve these delivery drafts.",
    }, { status: 500 });
  }
}
