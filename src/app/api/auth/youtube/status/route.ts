import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

async function authorize() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { response: NextResponse.json({ error: "Please sign in first." }, { status: 401 }) };
  if (!(await userHasPermission(supabase, user.id, "manage_youtube_connection"))) {
    return { response: NextResponse.json({ error: "You do not have permission to manage YouTube connections." }, { status: 403 }) };
  }
  return { supabase, user };
}

export async function GET() {
  const auth = await authorize();
  if ("response" in auth) return auth.response;
  const admin = createAdminClient();
  const { data, error } = await admin.from("youtube_connections")
    .select("youtube_channel_id, channel_title, connected_at")
    .eq("user_id", auth.user.id).order("connected_at", { ascending: false });
  if (error) {
    console.error("YouTube connection status lookup failed:", error);
    return NextResponse.json({ error: "Could not load saved YouTube connections." }, { status: 500 });
  }
  return NextResponse.json({ connections: (data ?? []).map((row) => ({
    channelId: row.youtube_channel_id, channelTitle: row.channel_title, connectedAt: row.connected_at,
  })) });
}

export async function DELETE(request: Request) {
  const auth = await authorize();
  if ("response" in auth) return auth.response;
  let body: { channelId?: unknown };
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "A valid YouTube channel ID is required." }, { status: 400 });
  }
  if (typeof body.channelId !== "string" || !body.channelId.trim()) {
    return NextResponse.json({ error: "A valid YouTube channel ID is required." }, { status: 400 });
  }
  const admin = createAdminClient();
  const { data: existing, error: lookupError } = await admin.from("youtube_connections")
    .select("youtube_channel_id").eq("user_id", auth.user.id)
    .eq("youtube_channel_id", body.channelId).maybeSingle();
  if (lookupError) {
    console.error("YouTube disconnect lookup failed:", lookupError);
    return NextResponse.json({ error: "Could not verify this YouTube connection." }, { status: 500 });
  }
  if (!existing) return NextResponse.json({ error: "That YouTube channel is not connected to this account." }, { status: 404 });

  const { error: tokenDeleteError } = await admin.from("youtube_connections").delete()
    .eq("user_id", auth.user.id).eq("youtube_channel_id", body.channelId);
  if (tokenDeleteError) {
    console.error("YouTube token deletion failed:", tokenDeleteError);
    return NextResponse.json({ error: "Could not remove the saved YouTube authorization." }, { status: 500 });
  }
  const { error: accountUpdateError } = await admin.from("social_accounts").update({ is_connected: false })
    .eq("user_id", auth.user.id).eq("platform", "youtube").eq("platform_account_id", body.channelId);
  if (accountUpdateError) {
    console.error("YouTube social account update failed:", accountUpdateError);
    return NextResponse.json({ error: "Authorization was removed, but account status could not be updated." }, { status: 500 });
  }
  return NextResponse.json({ disconnected: true, channelId: body.channelId });
}
