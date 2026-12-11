import type { SupabaseClient } from "@supabase/supabase-js";

export type ApplicationRole = "owner" | "admin" | "editor";

export type ApplicationPermission =
  | "view_dashboard"
  | "manage_content"
  | "upload_media"
  | "generate_captions"
  | "publish_content"
  | "manage_auto_pilot"
  | "manage_facebook_connection"
  | "manage_youtube_connection"
  | "manage_users";

const ROLE_PERMISSIONS: Record<ApplicationRole, readonly ApplicationPermission[]> = {
  owner: [
    "view_dashboard",
    "manage_content",
    "upload_media",
    "generate_captions",
    "publish_content",
    "manage_auto_pilot",
    "manage_facebook_connection",
    "manage_youtube_connection",
    "manage_users",
  ],
  admin: [
    "view_dashboard",
    "manage_content",
    "upload_media",
    "generate_captions",
    "publish_content",
    "manage_auto_pilot",
    "manage_facebook_connection",
    "manage_youtube_connection",
  ],
  editor: [
    "view_dashboard",
    "manage_content",
    "upload_media",
    "generate_captions",
  ],
};

const APPLICATION_ROLES = new Set<ApplicationRole>([
  "owner",
  "admin",
  "editor",
]);

export async function getApplicationRole(
  supabase: SupabaseClient,
  userId: string
): Promise<ApplicationRole | null> {
  const { data, error } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data || !APPLICATION_ROLES.has(data.role)) {
    return null;
  }

  return data.role as ApplicationRole;
}

export function hasPermission(
  role: ApplicationRole | null,
  permission: ApplicationPermission
): boolean {
  return role !== null && ROLE_PERMISSIONS[role].includes(permission);
}

export async function userHasPermission(
  supabase: SupabaseClient,
  userId: string,
  permission: ApplicationPermission
): Promise<boolean> {
  const role = await getApplicationRole(supabase, userId);
  return hasPermission(role, permission);
}
