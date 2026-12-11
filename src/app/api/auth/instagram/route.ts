import { NextResponse, connection } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { userHasPermission } from "@/lib/auth/permissions";

type InstagramAccount = {
  id: string;
  username?: string;
};

type MetaPage = {
  id: string;
  name: string;
  instagram_business_account?: InstagramAccount | null;
};

async function getAuthorizedContext() {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return { response: NextResponse.json({ error: "Please log in first." }, { status: 401 }) };
  }

  const canManageConnection = await userHasPermission(
    supabase,
    user.id,
    "manage_facebook_connection"
  );

  if (!canManageConnection) {
    return {
      response: NextResponse.json(
        { error: "You do not have permission to manage social connections." },
        { status: 403 }
      ),
    };
  }

  const token = process.env.META_SYSTEM_USER_ACCESS_TOKEN;
  if (!token) {
    return {
      response: NextResponse.json(
        { error: "The Meta system-user token is not configured." },
        { status: 500 }
      ),
    };
  }

  const url = new URL("https://graph.facebook.com/v27.0/me/accounts");
  url.searchParams.set(
    "fields",
    "id,name,tasks,instagram_business_account{id,username}"
  );
  url.searchParams.set("limit", "100");

  const metaResponse = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const result = await metaResponse.json();

  if (!metaResponse.ok) {
    console.error(
      "Meta Instagram account lookup failed:",
      result?.error?.message || `HTTP ${metaResponse.status}`
    );
    return {
      response: NextResponse.json(
        {
          error:
            "Meta could not read the Instagram accounts linked to your Pages. Check that the Meta token has pages_show_list, pages_read_engagement and instagram_basic permissions, and that the system user can access those Pages.",
        },
        { status: 502 }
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
      .eq("platform", "instagram");

    if (error) {
      console.error("Saved Instagram account lookup failed:", error);
      return NextResponse.json(
        { error: "Instagram accounts were found, but saved connections could not be loaded." },
        { status: 500 }
      );
    }

    const accounts = context.pages
      .filter((page) => page.instagram_business_account?.id)
      .map((page) => {
        const instagram = page.instagram_business_account!;
        const saved = savedAccounts?.find(
          (account) => account.platform_account_id === instagram.id
        );

        return {
          id: instagram.id,
          username: instagram.username || "",
          pageId: page.id,
          pageName: page.name,
          connected: saved?.is_connected ?? false,
          socialAccountId: saved?.id ?? null,
        };
      });

    return NextResponse.json({ accounts });
  } catch (error) {
    console.error("Instagram connection lookup failed:", error);
    return NextResponse.json(
      { error: "Something went wrong while checking Instagram access." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  await connection();

  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  if (!origin || origin !== requestUrl.origin) {
    return NextResponse.json({ connected: false, error: "Invalid request origin." }, { status: 403 });
  }

  if (!request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ connected: false, error: "Unsupported request format." }, { status: 415 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const pageId = typeof body?.pageId === "string" ? body.pageId.trim() : "";
    const instagramAccountId =
      typeof body?.instagramAccountId === "string"
        ? body.instagramAccountId.trim()
        : "";

    if (!pageId || !instagramAccountId) {
      return NextResponse.json(
        { connected: false, error: "Choose a linked Instagram account first." },
        { status: 400 }
      );
    }

    const context = await getAuthorizedContext();
    if ("response" in context) return context.response;

    // Recheck the Page-to-Instagram link with Meta; never trust IDs or names
    // supplied by the browser.
    const page = context.pages.find(
      (item) =>
        item.id === pageId &&
        item.instagram_business_account?.id === instagramAccountId
    );

    if (!page?.instagram_business_account) {
      return NextResponse.json(
        { connected: false, error: "That Instagram account is no longer linked to the selected Facebook Page." },
        { status: 404 }
      );
    }

    const instagram = page.instagram_business_account;
    const accountName = instagram.username
      ? `@${instagram.username}`
      : page.name;

    const { data: account, error: accountError } = await context.supabase
      .from("social_accounts")
      .upsert(
        {
          user_id: context.user.id,
          platform: "instagram",
          account_name: accountName,
          platform_account_id: instagram.id,
          is_connected: true,
          connected_at: new Date().toISOString(),
        },
        { onConflict: "user_id,platform,platform_account_id" }
      )
      .select("id")
      .single();

    if (accountError || !account) {
      console.error("Instagram account save failed:", accountError);
      return NextResponse.json(
        { connected: false, error: "Instagram is accessible, but the account could not be saved." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      connected: true,
      account: {
        id: instagram.id,
        username: instagram.username || "",
        pageName: page.name,
      },
      socialAccountId: account.id,
    });
  } catch (error) {
    console.error("Instagram connection save failed:", error);
    return NextResponse.json(
      { connected: false, error: "Something went wrong while saving the Instagram connection." },
      { status: 500 }
    );
  }
}
