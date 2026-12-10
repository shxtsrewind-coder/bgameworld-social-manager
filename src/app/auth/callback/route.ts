import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const url = request.nextUrl.clone();
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next");
  const safeNext = next === "/set-password" ? "/set-password" : "/";

  if (!code) {
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("error", "confirmation");
    return NextResponse.redirect(url);
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    console.error("Auth callback code exchange failed:", error);
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("error", "confirmation");
    return NextResponse.redirect(url);
  }

  url.pathname = safeNext;
  url.search = "";
  return NextResponse.redirect(url);
}
