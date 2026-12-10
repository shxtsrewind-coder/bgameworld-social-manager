import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";

const FACEBOOK_PAGE_ID = "1486405157887685";

export async function POST(request: Request) {
  await connection();

  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);

  if (!origin || origin !== requestUrl.origin) {
    return NextResponse.json(
      { connected: false, error: "Invalid request origin." },
      { status: 403 }
    );
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json(
      { connected: false, error: "Unsupported request format." },
      { status: 415 }
    );
  }

  try {
    const supabase = await createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { connected: false, error: "Please log in first." },
        { status: 401 }
      );
    }

    const canManageFacebook = await userHasPermission(
      supabase,
      user.id,
      "manage_facebook_connection"
    );

    if (!canManageFacebook) {
      return NextResponse.json(
        {
          connected: false,
          error: "You do not have permission to manage the Facebook connection.",
        },
        { status: 403 }
      );
    }

    const token = process.env.META_SYSTEM_USER_ACCESS_TOKEN;

    if (!token) {
      return NextResponse.json(
        {
          connected: false,
          error: "Meta system-user token is not configured.",
        },
        { status: 500 }
      );
    }

    const url = new URL(
      "https://" + "graph.facebook.com/v27.0/me/accounts"
    );

    url.searchParams.set("fields", "id,name,tasks");
    url.searchParams.set("limit", "100");

    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
    });

    const result = await response.json();

    if (!response.ok) {
      console.error(
        "Meta Page access verification failed:",
        result?.error?.message || `HTTP ${response.status}`
      );

      return NextResponse.json(
        {
          connected: false,
          error: "Meta could not verify Facebook Page access. Please try again.",
        },
        { status: response.status >= 500 ? 503 : 502 }
      );
    }

    const pages = Array.isArray(result.data) ? result.data : [];

    const page = pages.find(
      (item: { id: string }) => item.id === FACEBOOK_PAGE_ID
    );

    if (!page) {
      return NextResponse.json(
        {
          connected: false,
          error: "The configured Facebook Page is not available to this system user.",
        },
        { status: 404 }
      );
    }

    const { data: account, error: accountError } = await supabase
      .from("social_accounts")
      .upsert(
        {
          user_id: user.id,
          platform: "facebook",
          account_name: page.name,
          platform_account_id: page.id,
          is_connected: true,
          connected_at: new Date().toISOString(),
        },
        {
          onConflict: "user_id,platform,platform_account_id",
        }
      )
      .select("id")
      .single();

    if (accountError || !account) {
      console.error("Facebook account save failed:", accountError);

      return NextResponse.json(
        {
          connected: false,
          error: "Facebook is accessible, but the Page could not be saved.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      connected: true,
      page: {
        id: page.id,
        name: page.name,
      },
      socialAccountId: account.id,
    });
  } catch (error) {
    console.error("Facebook connection check failed:", error);

    return NextResponse.json(
      {
        connected: false,
        error: "Something went wrong while checking Facebook access.",
      },
      { status: 500 }
    );
  }
}
