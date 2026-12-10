import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const url = request.nextUrl.clone();
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  const next = url.searchParams.get("next");
  const safeNext = next === "/set-password" ? "/set-password" : "/";

  const supabase = await createClient();
  let authError: { message: string } | null = null;

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    authError = error;
  } else if (tokenHash && type === "invite") {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: "invite",
    });
    authError = error;
  } else {
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("error", "confirmation");
    return NextResponse.redirect(url);
  }

  if (authError) {
    console.error("Auth callback verification failed:", authError.message);
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("error", "confirmation");
    return NextResponse.redirect(url);
  }

  url.pathname = safeNext;
  url.search = "";
  return NextResponse.redirect(url);
}
