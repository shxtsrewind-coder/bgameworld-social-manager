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
    const [roleResult, firstPage] = await Promise.all([
      admin.from("user_roles").select("user_id, role"),
      admin.auth.admin.listUsers({ page: 1, perPage: 100 }),
    ]);

    if (roleResult.error || firstPage.error) {
      console.error("Workspace user listing failed:", roleResult.error || firstPage.error);
      return NextResponse.json({ error: "Could not load workspace users." }, { status: 500 });
    }

    const allAuthUsers = [...(firstPage.data?.users ?? [])];
    let page = 2;
    while ((firstPage.data?.users ?? []).length === 100) {
      const nextPage = await admin.auth.admin.listUsers({ page, perPage: 100 });
      if (nextPage.error) {
        console.error("Workspace user pagination failed:", nextPage.error);
        return NextResponse.json({ error: "Could not load workspace users." }, { status: 500 });
      }
      allAuthUsers.push(...(nextPage.data?.users ?? []));
      if ((nextPage.data?.users ?? []).length < 100) break;
      page += 1;
    }

    const roleByUserId = new Map((roleResult.data ?? []).map((item) => [item.user_id, item.role]));
    const users = allAuthUsers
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

    // Restore a previously revoked account without creating a duplicate Auth user.
    if (body && typeof body === "object" && typeof body.userId === "string") {
      const targetUserId = body.userId;
      const restoreRole = body.role;
      if (
        !hasValidUserId(targetUserId) ||
        !INVITABLE_ROLES.has(String(restoreRole))
      ) {
        return NextResponse.json({ error: "Choose a valid user and role." }, { status: 400 });
      }

      const admin = createAdminClient();
      const [{ data: targetResult, error: targetError }, { data: existingRole, error: roleLookupError }] =
        await Promise.all([
          admin.auth.admin.getUserById(targetUserId),
          admin.from("user_roles").select("role").eq("user_id", targetUserId).maybeSingle(),
        ]);

      if (targetError || !targetResult.user) {
        console.error("Workspace account restoration lookup failed:", targetError);
        return NextResponse.json({ error: "Could not find that account." }, { status: 404 });
      }
      if (roleLookupError) {
        console.error("Workspace restoration role lookup failed:", roleLookupError);
        return NextResponse.json({ error: "Could not verify existing workspace access." }, { status: 500 });
      }
      if (!existingRole || existingRole.role !== "revoked") {
        return NextResponse.json({ error: "This account is not marked as revoked." }, { status: 409 });
      }

      const { error: restoreError } = await admin.from("user_roles")
        .update({ role: restoreRole, updated_at: new Date().toISOString() })
        .eq("user_id", targetUserId)
        .eq("role", "revoked");
      if (restoreError) {
        console.error("Workspace account restoration failed:", restoreError);
        return NextResponse.json({ error: "Could not restore workspace access." }, { status: 500 });
      }

      return NextResponse.json({ success: true, message: "Workspace access restored." });
    }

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
        redirectTo: new URL("/auth/callback?next=/set-password", origin).toString(),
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

      // Roll back the newly created Auth account so an unassigned invite
      // cannot become a stranded account that blocks a future invitation.
      const { error: rollbackError } = await admin.auth.admin.deleteUser(invitation.user.id);
      if (rollbackError) {
        console.error("Workspace invitation rollback failed:", rollbackError);
      }

      return NextResponse.json(
        {
          error: rollbackError
            ? "The invitation could not be fully completed. Contact the workspace owner before trying again."
            : "The invitation could not be completed. Please try again.",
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


async function requireOwner() {
  const authClient = await createClient();
  const {
    data: { user },
    error,
  } = await authClient.auth.getUser();

  if (error || !user) {
    return {
      response: NextResponse.json({ error: "Please sign in again." }, { status: 401 }),
      user: null,
    };
  }

  const role = await getApplicationRole(authClient, user.id);
  if (role !== "owner") {
    return {
      response: NextResponse.json({ error: "Only the workspace owner can manage users." }, { status: 403 }),
      user: null,
    };
  }

  return { response: null, user };
}

async function readManagementBody(request: Request) {
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return null;
  }
  return request.json().catch(() => null);
}

function hasValidUserId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function hasSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return Boolean(origin && origin === new URL(request.url).origin);
}

export async function PATCH(request: Request) {
  if (!hasSameOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  const owner = await requireOwner();
  if (owner.response) return owner.response;
  if (!owner.user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  const body = await readManagementBody(request);
  const targetUserId = body && typeof body === "object" ? body.userId : null;
  const requestedRole = body && typeof body === "object" ? body.role : null;

  if (!hasValidUserId(targetUserId) || !INVITABLE_ROLES.has(String(requestedRole))) {
    return NextResponse.json({ error: "Choose a valid user and role." }, { status: 400 });
  }

  if (targetUserId === owner.user.id) {
    return NextResponse.json({ error: "You cannot change your own Owner access." }, { status: 403 });
  }

  try {
    const admin = createAdminClient();
    const { data: target, error: lookupError } = await admin
      .from("user_roles")
      .select("role")
      .eq("user_id", targetUserId)
      .maybeSingle();

    if (lookupError) {
      console.error("Workspace role lookup failed:", lookupError);
      return NextResponse.json({ error: "Could not verify that user's access." }, { status: 500 });
    }

    if (!target) {
      return NextResponse.json({ error: "Workspace user not found." }, { status: 404 });
    }

    if (target.role === "owner") {
      return NextResponse.json({ error: "The Owner role is protected and cannot be changed here." }, { status: 403 });
    }

    const { error: updateError } = await admin
      .from("user_roles")
      .update({ role: requestedRole, updated_at: new Date().toISOString() })
      .eq("user_id", targetUserId)
      .neq("role", "owner");

    if (updateError) {
      console.error("Workspace role update failed:", updateError);
      return NextResponse.json({ error: "Could not update the user's role." }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: "User role updated." });
  } catch (error) {
    console.error("Workspace role update endpoint failed:", error);
    return NextResponse.json({ error: "Could not update the user's role." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  if (!hasSameOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  const owner = await requireOwner();
  if (owner.response) return owner.response;
  if (!owner.user) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  const body = await readManagementBody(request);
  const targetUserId = body && typeof body === "object" ? body.userId : null;

  if (!hasValidUserId(targetUserId)) {
    return NextResponse.json({ error: "Choose a valid workspace user." }, { status: 400 });
  }

  if (targetUserId === owner.user.id) {
    return NextResponse.json({ error: "You cannot revoke your own Owner access." }, { status: 403 });
  }

  try {
    const admin = createAdminClient();
    const { data: target, error: lookupError } = await admin
      .from("user_roles")
      .select("role")
      .eq("user_id", targetUserId)
      .maybeSingle();

    if (lookupError) {
      console.error("Workspace access lookup failed:", lookupError);
      return NextResponse.json({ error: "Could not verify that user's access." }, { status: 500 });
    }

    if (!target) {
      return NextResponse.json({ error: "Workspace user not found." }, { status: 404 });
    }

    if (target.role === "owner") {
      return NextResponse.json({ error: "The Owner account is protected and cannot be removed here." }, { status: 403 });
    }

    const { error: deleteError } = await admin
      .from("user_roles")
      .update({ role: "revoked", updated_at: new Date().toISOString() })
      .eq("user_id", targetUserId)
      .neq("role", "owner");

    if (deleteError) {
      console.error("Workspace access revocation failed:", deleteError);
      return NextResponse.json({ error: "Could not revoke workspace access." }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: "Workspace access revoked." });
  } catch (error) {
    console.error("Workspace access revocation endpoint failed:", error);
    return NextResponse.json({ error: "Could not revoke workspace access." }, { status: 500 });
  }
}
