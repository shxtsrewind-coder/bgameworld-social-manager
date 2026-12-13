import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function auth() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  return { supabase, user: error ? null : user };
}

export async function GET() {
  await connection();
  try {
    const { supabase, user } = await auth();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "upload_media"))) return NextResponse.json({ error: "You do not have permission to manage folders." }, { status: 403 });
    const admin = createAdminClient();
    const [{ data: folders, error: folderError }, { data: legacyFolders, error: legacyFolderError }] = await Promise.all([
      admin.from("media_folders").select("id,parent_id,name,created_at").eq("user_id", user.id).order("name"),
      admin.from("content_categories").select("id,name,user_id,created_at").or(`user_id.eq.${user.id},user_id.is.null`).order("name"),
    ]);
    if (folderError) throw folderError;
    if (legacyFolderError) throw legacyFolderError;
    // Library folders (media_folders) can receive uploads; older categories can't.
    const uploadable = new Set((folders ?? []).map((item) => item.id));
    const combinedFolders = (legacyFolders ?? []).map((item) => ({ id: item.id, parent_id: null, name: item.name, created_at: item.created_at, source: "category", uploadable: uploadable.has(item.id) }));
    const seen = new Set(combinedFolders.map((item) => item.id));
    for (const item of folders ?? []) if (!seen.has(item.id)) combinedFolders.push({ ...item, source: "shared", uploadable: true });
    return NextResponse.json({ folders: combinedFolders });
  } catch (error) {
    console.error("Folder listing failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load folders." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  try {
    const { supabase, user } = await auth();
    if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    if (!(await userHasPermission(supabase, user.id, "upload_media"))) return NextResponse.json({ error: "You do not have permission to create folders." }, { status: 403 });
    const body = await request.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.trim().slice(0,120) : "";
    const parentId = body?.parentId == null ? null : body.parentId;
    if (!name || (parentId !== null && (typeof parentId !== "string" || !UUID.test(parentId)))) return NextResponse.json({ error: "Enter a valid folder name and parent folder." }, { status: 400 });
    const admin = createAdminClient();
    if (parentId) {
      const { data: parent, error } = await admin.from("media_folders").select("id").eq("id", parentId).eq("user_id", user.id).maybeSingle();
      if (error || !parent) return NextResponse.json({ error: "Parent folder was not found." }, { status: 404 });
    }
    const { data: folder, error } = await admin.from("media_folders").insert({ user_id: user.id, parent_id: parentId, name }).select("id,parent_id,name,created_at").single();
    if (error) {
      if (error.code === "23505") return NextResponse.json({ error: "A folder with that name already exists here." }, { status: 409 });
      throw error;
    }
    return NextResponse.json({ success: true, folder }, { status: 201 });
  } catch (error) {
    console.error("Folder creation failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not create the folder." }, { status: 500 });
  }
}
