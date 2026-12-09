import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

const FACEBOOK_PAGE_ID = "1486405157887685";

export async function GET() {
  try {
    // Verify that the dashboard user is logged in.
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: "Please log in first." },
        { status: 401 }
      );
    }

    // Read the Meta token only on the server.
    const token = process.env.META_SYSTEM_USER_ACCESS_TOKEN;

    if (!token) {
      return NextResponse.json(
        { error: "Meta system-user token is not configured." },
        { status: 500 }
      );
    }

    // Ask Meta which Pages this system user can access.
    const url = new URL(
      "https://graph.facebook.com/v27.0/me/accounts"
    );

    url.searchParams.set("fields", "id,name,tasks,access_token");
    url.searchParams.set("limit", "100");
    url.searchParams.set("access_token", token);

    const response = await fetch(url, { cache: "no-store" });
    const result = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        {
          error:
            result?.error?.message ||
            "Meta could not verify the Page access.",
        },
        { status: response.status }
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
          error: "Mr. Bean FanPage was not found.",
          availablePages: pages.map(
            (item: { id: string; name: string }) => ({
              id: item.id,
              name: item.name,
            })
          ),
        },
        { status: 404 }
      );
    }

    // Never send either access token to the browser.
    return NextResponse.json({
      connected: true,
      page: {
        id: page.id,
        name: page.name,
        tasks: page.tasks,
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Something went wrong while checking Facebook access." },
      { status: 500 }
    );
  }
}