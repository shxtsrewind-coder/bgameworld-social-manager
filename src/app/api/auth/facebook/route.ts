import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";

const LEGACY_FACEBOOK_PAGE_ID = "1486405157887685";

type MetaPage = {
  id: string;
  name: string;
  tasks?: string[];
};

async function getAuthorizedContext() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return { response: NextResponse.json({ connected: false, error: "Please log in first." }, { status: 401 }) };
  }

  const canManageFacebook = await userHasPermission(
    supabase,
    user.id,
    "manage_facebook_connection"
  );

  if (!canManageFacebook) {
    return {
      response: NextResponse.json(
        { connected: false, error: "You do not have permission to manage the Facebook connection." },
        { status: 403 }
      ),
    };
  }

  const token = process.env.META_SYSTEM_USER_ACCESS_TOKEN;
  if (!token) {
    return {
      response: NextResponse.json(
        { connected: false, error: "Meta system-user token is not configured." },
        { status: 500 }
      ),
    };
  }

  const url = new URL("https://graph.facebook.com/v27.0/me/accounts");
  url.searchParams.set("fields", "id,name,tasks");
  url.searchParams.set("limit", "100");

  const metaResponse = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const result = await metaResponse.json();

  if (!metaResponse.ok) {
    console.error(
      "Meta Page access verification failed:",
      result?.error?.message || `HTTP ${metaResponse.status}`
    );
    return {
      response: NextResponse.json(
        { connected: false, error: "Meta could not verify Facebook Page access. Please try again." },
        { status: metaResponse.status >= 500 ? 503 : 502 }
      ),
    };
  }

  const pages: MetaPage[] = Array.isArray(result.data)
    ? result.data.filter(
        (page: unknown): page is MetaPage =>
          typeof page === "object" &&
          page !== null &&
          "id" in page &&
          typeof page.id === "string" &&
          "name" in page &&
          typeof page.name === "string"
      )
    : [];

  return { supabase, user, pages };
}

export async function GET() {
  await connection();

  try {
    const context = await getAuthorizedContext();
    if ("response" in context) return context.response;

    const { data: savedAccounts, error } = await context.supabase
      .from("social_accounts")
      .select("id, account_name, platform_account_id, is_connected")
      .eq("user_id", context.user.id)
      .eq("platform", "facebook");

    if (error) {
      console.error("Facebook account list failed:", error);
      return NextResponse.json(
        { connected: false, error: "Facebook Pages were found, but saved connections could not be loaded." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      connected: savedAccounts?.some((account) => account.is_connected) ?? false,
      pages: context.pages.map((page) => ({
        id: page.id,
        name: page.name,
        tasks: page.tasks ?? [],
        connected: savedAccounts?.some(
          (account) => account.platform_account_id === page.id && account.is_connected
        ) ?? false,
        socialAccountId: savedAccounts?.find(
          (account) => account.platform_account_id === page.id
        )?.id ?? null,
      })),
    });
  } catch (error) {
    console.error("Facebook Page listing failed:", error);
    return NextResponse.json(
      { connected: false, error: "Something went wrong while checking Facebook access." },
      { status: 500 }
    );
  }
}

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
    const body = await request.json().catch(() => ({}));
    const requestedPageId =
      typeof body?.pageId === "string" && body.pageId.trim()
        ? body.pageId.trim()
        : LEGACY_FACEBOOK_PAGE_ID;

    const context = await getAuthorizedContext();
    if ("response" in context) return context.response;

    // The browser only supplies an ID. The Page name and access are always
    // verified against Meta's live system-user account list before saving.
    const page = context.pages.find((item) => item.id === requestedPageId);
    if (!page) {
      return NextResponse.json(
        {
          connected: false,
          error: "That Facebook Page is not available to this system user. Check its Meta Business access and try again.",
        },
        { status: 404 }
      );
    }

    const { data: account, error: accountError } = await context.supabase
      .from("social_accounts")
      .upsert(
        {
          user_id: context.user.id,
          platform: "facebook",
          account_name: page.name,
          platform_account_id: page.id,
          is_connected: true,
          connected_at: new Date().toISOString(),
        },
        { onConflict: "user_id,platform,platform_account_id" }
      )
      .select("id")
      .single();

    if (accountError || !account) {
      console.error("Facebook account save failed:", accountError);
      return NextResponse.json(
        { connected: false, error: "Facebook is accessible, but the Page could not be saved." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      connected: true,
      page: { id: page.id, name: page.name },
      socialAccountId: account.id,
    });
  } catch (error) {
    console.error("Facebook connection check failed:", error);
    return NextResponse.json(
      { connected: false, error: "Something went wrong while checking Facebook access." },
      { status: 500 }
    );
  }
}
