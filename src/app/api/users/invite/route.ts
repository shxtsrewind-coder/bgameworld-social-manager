import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getApplicationRole } from "@/lib/auth/permissions";

const INVITABLE_ROLES = new Set(["admin", "editor"]);

export async function GET() {
  try {
    const authClient = await createClient();
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    }

    const role = await getApplicationRole(authClient, user.id);
    if (role !== "owner") {
      return NextResponse.json({ error: "Only the workspace owner can view users." }, { status: 403 });
    }

    const admin = createAdminClient();
    const [{ data: userList, error: usersError }, { data: roleRows, error: rolesError }] =
      await Promise.all([
        admin.auth.admin.listUsers({ page: 1, perPage: 100 }),
        admin.from("user_roles").select("user_id, role"),
      ]);

    if (usersError || rolesError) {
      console.error("Workspace user listing failed:", usersError || rolesError);
      return NextResponse.json({ error: "Could not load workspace users." }, { status: 500 });
    }

    const roleByUserId = new Map((roleRows ?? []).map((item) => [item.user_id, item.role]));
    const users = (userList?.users ?? [])
      .filter((item) => roleByUserId.has(item.id))
      .map((item) => ({
        id: item.id,
        email: item.email ?? "",
        role: roleByUserId.get(item.id),
        createdAt: item.created_at,
        lastSignInAt: item.last_sign_in_at,
        emailConfirmed: Boolean(item.email_confirmed_at),
      }));

    return NextResponse.json({ users });
  } catch (error) {
    console.error("Workspace user listing endpoint failed:", error);
    return NextResponse.json({ error: "Could not load workspace users." }, { status: 500 });
  }
}

export async function POST(request: Request) {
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

    const role = await getApplicationRole(authClient, user.id);
    if (role !== "owner") {
      return NextResponse.json(
        { error: "Only the workspace owner can invite users." },
        { status: 403 },
      );
    }

    const body = await request.json().catch(() => null);
    const email =
      body && typeof body === "object" && typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";
    const requestedRole =
      body && typeof body === "object" && typeof body.role === "string"
        ? body.role
        : "";

    if (
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !INVITABLE_ROLES.has(requestedRole)
    ) {
      return NextResponse.json(
        { error: "Enter a valid email and choose Admin or Editor." },
        { status: 400 },
      );
    }

    const admin = createAdminClient();
    const { data: invitation, error: inviteError } =
      await admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: new URL("/login", origin).toString(),
      });

    if (inviteError || !invitation.user) {
      console.error("Workspace invitation failed:", inviteError);
      return NextResponse.json(
        { error: "Could not send the invitation. The address may already have an account." },
        { status: 409 },
      );
    }

    const { error: roleError } = await admin.from("user_roles").insert({
      user_id: invitation.user.id,
      role: requestedRole,
    });

    if (roleError) {
      console.error("Workspace invitation role assignment failed:", roleError);
      return NextResponse.json(
        {
          error: "The invitation was created, but workspace access could not be assigned. Contact the owner before the invitee signs in.",
        },
        { status: 500 },
      );
    }

    return NextResponse.json(
      { success: true, message: "Invitation sent successfully." },
      { status: 201 },
    );
  } catch (error) {
    console.error("Workspace invitation endpoint failed:", error);
    return NextResponse.json(
      { error: "Could not send the workspace invitation." },
      { status: 500 },
    );
  }
}
