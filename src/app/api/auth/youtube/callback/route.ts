import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { userHasPermission } from "@/lib/auth/permissions";
import { encryptGoogleToken } from "@/lib/youtube/crypto";

const STATE_COOKIE = "youtube_oauth_state";

function safeStateMatch(expected: string, received: string) {
  const left = Buffer.from(expected);
  const right = Buffer.from(received);
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const cookieStore = await cookies();
  const expectedState = cookieStore.get(STATE_COOKIE)?.value;
  cookieStore.set(STATE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth/youtube/callback",
    maxAge: 0,
  });

  const fail = (message: string, status = 400) =>
    NextResponse.redirect(new URL("/?youtube_error=" + encodeURIComponent(message), request.url));

  if (url.searchParams.has("error")) return fail("Google authorization was cancelled.");
  const code = url.searchParams.get("code");
  const receivedState = url.searchParams.get("state");
  if (!code || !expectedState || !receivedState || !safeStateMatch(expectedState, receivedState)) {
    return fail("YouTube authorization could not be verified. Please try again.");
  }

  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.redirect(new URL("/login?error=session_expired", request.url));
  if (!(await userHasPermission(supabase, user.id, "manage_youtube_connection"))) {
    return fail("You do not have permission to connect YouTube.", 403);
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return fail("Google OAuth is not configured.", 500);

  try {
    const redirectUri = new URL("/api/auth/youtube/callback", request.url).toString();
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
      cache: "no-store",
    });
    const tokens = await tokenResponse.json();
    if (!tokenResponse.ok || typeof tokens.access_token !== "string") {
      console.error("Google token exchange failed:", tokenResponse.status, tokens.error, tokens.error_description);
      return fail("Google could not complete the YouTube connection. Please try again.", 502);
    }

    const channelUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
    channelUrl.searchParams.set("part", "snippet");
    channelUrl.searchParams.set("mine", "true");
    const channelResponse = await fetch(channelUrl, {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      cache: "no-store",
    });
    const channelResult = await channelResponse.json();
    const channel = Array.isArray(channelResult.items) ? channelResult.items[0] : null;
    const channelId = channel?.id;
    const channelTitle = channel?.snippet?.title;
    if (!channelResponse.ok || typeof channelId !== "string" || typeof channelTitle !== "string") {
      const apiError = channelResult?.error;
      console.error("YouTube channel lookup failed:", {
        httpStatus: channelResponse.status,
        apiStatus: apiError?.status,
        apiMessage: apiError?.message,
        reasons: Array.isArray(apiError?.errors) ? apiError.errors.map((item: { reason?: string }) => item.reason).filter(Boolean) : [],
      });
      return fail("Google authorized access, but YouTube's API could not retrieve the channel. Please try again after the API configuration is checked.", 502);
    }

    const admin = createAdminClient();
    const { data: previousConnection, error: previousError } = await admin
      .from("youtube_connections")
      .select("encrypted_refresh_token")
      .eq("user_id", user.id)
      .eq("youtube_channel_id", channelId)
      .maybeSingle();
    if (previousError) {
      console.error("Existing YouTube token lookup failed:", previousError);
      return fail("The existing YouTube connection could not be checked. Please try again.", 500);
    }

    const encryptedAccessToken = encryptGoogleToken(tokens.access_token);
    const encryptedRefreshToken = typeof tokens.refresh_token === "string"
      ? encryptGoogleToken(tokens.refresh_token)
      : previousConnection?.encrypted_refresh_token ?? null;
    const { error: tokenError } = await admin.from("youtube_connections").upsert({
      user_id: user.id,
      youtube_channel_id: channelId,
      channel_title: channelTitle,
      encrypted_access_token: encryptedAccessToken,
      encrypted_refresh_token: encryptedRefreshToken,
      token_expires_at: new Date(Date.now() + Number(tokens.expires_in || 3600) * 1000).toISOString(),
      scopes: typeof tokens.scope === "string" ? tokens.scope.split(" ") : [],
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id,youtube_channel_id" });

    if (tokenError) {
      console.error("YouTube token storage failed:", tokenError);
      return fail("YouTube was authorized, but the secure connection could not be saved.", 500);
    }

    const { error: accountError } = await supabase.from("social_accounts").upsert({
      user_id: user.id,
      platform: "youtube",
      account_name: channelTitle,
      platform_account_id: channelId,
      is_connected: true,
      connected_at: new Date().toISOString(),
    }, { onConflict: "user_id,platform,platform_account_id" });

    if (accountError) {
      console.error("YouTube account identity save failed:", accountError);
      return fail("The YouTube channel was authorized, but its account record could not be saved.", 500);
    }

    return NextResponse.redirect(new URL("/?youtube_connected=1", request.url));
  } catch (error) {
    console.error("YouTube OAuth callback failed:", error);
    return fail("Something went wrong while completing the YouTube connection.", 500);
  }
}
