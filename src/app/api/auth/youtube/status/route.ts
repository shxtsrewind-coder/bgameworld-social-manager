import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) {
    return NextResponse.json({ connected: false, error: "Please sign in first." }, { status: 401 });
  }
  if (!(await userHasPermission(supabase, user.id, "manage_youtube_connection"))) {
    return NextResponse.json({ connected: false, error: "You do not have permission to view YouTube connections." }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data, error: queryError } = await admin.schema("private")
    .from("youtube_connections")
    .select("youtube_channel_id, channel_title, connected_at")
    .eq("user_id", user.id)
    .order("connected_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (queryError) {
    console.error("YouTube connection status lookup failed:", queryError);
    return NextResponse.json({ connected: false, error: "Could not load the saved YouTube connection." }, { status: 500 });
  }

  return NextResponse.json({
    connected: Boolean(data),
    channelId: data?.youtube_channel_id ?? null,
    channelTitle: data?.channel_title ?? null,
  });
}
