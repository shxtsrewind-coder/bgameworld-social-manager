import { redirect } from "next/navigation";

import { getApplicationRole } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import UsersClient from "./users-client";

export const instant = false;

export default async function UsersPage() {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    redirect("/login");
  }

  const role = await getApplicationRole(supabase, user.id);
  if (role !== "owner") {
    redirect("/");
  }

  return <UsersClient />;
}
